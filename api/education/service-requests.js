import { getDatabase, sendJson, cleanText, validPhone } from "../../lib/neon-db.js";

const validEmail = (value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "METHOD_NOT_ALLOWED" });
  }

  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.consent_given !== true) {
      return sendJson(res, 400, { error: "CONSENT_REQUIRED" });
    }

    const serviceCode = cleanText(body.service_code, 80);
    if (!serviceCode || serviceCode === "student_registration") {
      return sendJson(res, 400, { error: "INVALID_SERVICE" });
    }

    const sql = getDatabase("education");
    const found = await sql`
      SELECT id, service_code, service_name, form_fields, consent_text
      FROM education.service_catalog
      WHERE service_code = ${serviceCode} AND is_active = true
      LIMIT 1
    `;
    if (!found.length) return sendJson(res, 404, { error: "SERVICE_NOT_FOUND" });

    const service = found[0];
    if (!service.consent_text || body.consent_text !== service.consent_text) {
      return sendJson(res, 400, { error: "CONSENT_TEXT_MISMATCH" });
    }

    const configuredFields = Array.isArray(service.form_fields) ? service.form_fields : [];
    const fieldsByKey = new Map();
    for (const field of configuredFields) {
      if (field && typeof field.key === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(field.key)) {
        fieldsByKey.set(field.key, field);
      }
    }

    const allowedKeys = new Set(["applicant_name", "applicant_phone", "applicant_email", "notes", "curriculum_track", "curriculum_country", "curriculum_reference", "has_existing_file", "tuition_period", "installment_count", "gender", "date_of_birth", "nationality", "identity_type", "identity_number", "guardian_name", "guardian_relationship", "guardian_phone", "address", ...fieldsByKey.keys()]);
    const payload = {};
    for (const key of allowedKeys) {
      if (!(key in body)) continue;
      const value = body[key];
      const field = fieldsByKey.get(key);
      if (value === null || value === undefined || value === "") continue;

      if (key === "applicant_phone") {
        const v = cleanText(typeof value === "string" ? value : "", 30);
        if (v && !validPhone(v)) return sendJson(res, 400, { error: "INVALID_PHONE" });
        if (v) payload[key] = v;
        continue;
      }
      if (key === "applicant_email") {
        const v = cleanText(typeof value === "string" ? value : "", 254);
        if (!validEmail(v)) return sendJson(res, 400, { error: "INVALID_EMAIL" });
        if (v) payload[key] = v;
        continue;
      }
      if (key === "guardian_phone") {
        const v = cleanText(typeof value === "string" ? value : "", 30);
        if (v && !validPhone(v)) return sendJson(res, 400, { error: "INVALID_PHONE" });
        if (v) payload[key] = v;
        continue;
      }
      if (key === "gender") {
        const v = cleanText(typeof value === "string" ? value : "", 10);
        if (!["male", "female"].includes(v)) return sendJson(res, 400, { error: "INVALID_SERVICE_FIELDS" });
        payload[key] = v;
        continue;
      }
      if (field?.type === "number") {
        const n = typeof value === "number" ? value : Number(value);
        if (!Number.isFinite(n) || n < 0 || n > 10000000) {
          return sendJson(res, 400, { error: "INVALID_SERVICE_FIELDS" });
        }
        payload[key] = n;
        continue;
      }
      const v = cleanText(typeof value === "string" ? value : "", key === "notes" ? 1000 : 500);
      if (!v) continue;
      if (field?.type === "email" && !validEmail(v)) {
        return sendJson(res, 400, { error: "INVALID_EMAIL" });
      }
      if (field?.type === "tel" && !validPhone(v)) {
        return sendJson(res, 400, { error: "INVALID_PHONE" });
      }
      if (field?.type === "select" && Array.isArray(field.options) &&
          !field.options.some(option => option && option.value === v)) {
        return sendJson(res, 400, { error: "INVALID_SERVICE_FIELDS" });
      }
      payload[key] = v;
    }

    const curriculumRequired = ["program_application", "course_registration", "activity_join"].includes(serviceCode);
    if (curriculumRequired) {
      const curriculumTrack = payload.curriculum_track;
      const curriculumCountry = cleanText(payload.curriculum_country, 100);
      const curriculumReference = cleanText(payload.curriculum_reference, 200);
      if (!["saudi_curriculum", "multi_country_curriculum"].includes(curriculumTrack) ||
          !curriculumReference ||
          (curriculumTrack === "multi_country_curriculum" && curriculumCountry.length < 2)) {
        return sendJson(res, 400, { error: "INVALID_SERVICE_FIELDS" });
      }
      payload.curriculum_country = curriculumTrack === "saudi_curriculum"
        ? "المملكة العربية السعودية"
        : curriculumCountry;
      payload.curriculum_reference = curriculumReference;
    }
    if (serviceCode === "university_guidance") {
      const tuitionPeriod = payload.tuition_period;
      const installmentCount = payload.installment_count;
      if (!["term", "annual"].includes(tuitionPeriod) ||
          (tuitionPeriod === "term" && !["2", "3"].includes(installmentCount)) ||
          (tuitionPeriod === "annual" && installmentCount)) {
        return sendJson(res, 400, { error: "INVALID_TUITION_PERIOD" });
      }
    }

    if (["program_application", "course_registration", "activity_join"].includes(serviceCode)) {
      if (!["yes", "no"].includes(payload.has_existing_file)) {
        return sendJson(res, 400, { error: "INVALID_SERVICE_FIELDS" });
      }
    }

    for (const field of configuredFields) {
      if (!field?.required || typeof field.key !== "string") continue;
      if (serviceCode === "university_guidance" &&
          ["country_interest", "academic_system", "budget_range", "notes", "study_period"].includes(field.key)) continue;
      const value = payload[field.key];
      if (value === undefined || value === null || value === "") {
        return sendJson(res, 400, { error: "INVALID_SERVICE_FIELDS" });
      }
    }

    const applicantName = cleanText(payload.applicant_name, 120);
    const phone = cleanText(payload.applicant_phone, 30);
    const email = cleanText(payload.applicant_email, 254);
    if (applicantName.length < 2) {
      return sendJson(res, 400, { error: "INVALID_SERVICE_FIELDS" });
    }
    if (!phone && !email) {
      return sendJson(res, 400, { error: "INVALID_CONTACT" });
    }

    // Files remain disabled until a private education-only storage path is available.
    // Ignore every client-supplied attachment path or metadata field.
    const requestNumber = "EDU-SVC-" + Date.now().toString(36).toUpperCase() + "-" +
      crypto.randomUUID().slice(0, 6).toUpperCase();
    const rows = await sql`
      INSERT INTO education.service_requests
        (request_number, applicant_name, phone, applicant_email, service_code,
         payload, status, consent_given, consent_recorded_at, consent_text)
      VALUES
        (${requestNumber}, ${applicantName}, NULLIF(${phone}, ''),
         NULLIF(${email}, ''), ${serviceCode}, ${JSON.stringify(payload)}::jsonb,
         'new', true, now(), ${service.consent_text})
      RETURNING id, request_number, status, created_at
    `;
    // Queue a minimal follow-up task without copying applicant PII into the task list.
    // Request intake remains successful if the task queue is temporarily unavailable.
    let followUpQueued = false;
    try {
      await sql`
        INSERT INTO education.tasks (title, description, assigned_to, due_at, status)
        VALUES (
          ${"مراجعة طلب خدمة " + service.service_name + " — " + requestNumber},
          ${"رقم الطلب: " + requestNumber + "\nرمز الخدمة: " + serviceCode + "\nالمطلوب: مراجعة البيانات والمرفقات عند إتاحتها، تحديد النواقص، ثم متابعة الطلب وفق إجراء الإدارة. لا يُعد الاستلام قبولًا نهائيًا."},
          ${"منسق القبول والسجلات التعليمية — ذكاء اصطناعي"},
          now() + interval '1 day',
          'open'
        )
      `;
      followUpQueued = true;
    } catch (taskError) {
      console.error("SERVICE_REQUEST_FOLLOWUP_TASK_FAILED", taskError?.code || "unknown");
    }
    return sendJson(res, 201, {
      ok: true,
      request: rows[0],
      follow_up_queued: followUpQueued,
      message: "تم استلام الطلب وإرساله للمراجعة الإدارية؛ الاستلام لا يعني القبول النهائي."
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return sendJson(res, status, {
      error: status === 503 ? error.message : "SERVICE_REQUEST_FAILED"
    });
  }
}
