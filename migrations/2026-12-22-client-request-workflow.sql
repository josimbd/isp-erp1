-- Additive installation-scoped metadata for the existing customer request.
-- The original customer_requests row and its status/primary technician remain canonical.
CREATE TABLE IF NOT EXISTS customer_request_workflow (
 request_id INTEGER PRIMARY KEY REFERENCES customer_requests(id),
 tenant_id TEXT NOT NULL,
 branch_id INTEGER REFERENCES branches(id),
 pop_id INTEGER REFERENCES pops(id),
 gender TEXT, occupation TEXT, birth_date TEXT, father_name TEXT, mother_name TEXT,
 document_type TEXT CHECK(document_type IS NULL OR document_type IN ('nid','birth_certificate')),
 document_ciphertext TEXT, registration_number TEXT,
 alternate_phone TEXT, facebook TEXT, linkedin TEXT,
 district TEXT, upazila TEXT, road TEXT, house TEXT, permanent_address TEXT,
 requested_billing_status TEXT CHECK(requested_billing_status IS NULL OR requested_billing_status IN ('Active','Inactive','Personal','Free','Left')),
 reference_name TEXT, reference_phone TEXT,
 converted_customer_id INTEGER UNIQUE REFERENCES customers(id),
 assigned_department TEXT,
 assigned_staff_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(assigned_staff_json) AND json_type(assigned_staff_json)='array' AND json_array_length(assigned_staff_json)<=10),
 otc_state TEXT NOT NULL DEFAULT 'unverified' CHECK(otc_state IN ('unverified','unpaid','reported_paid','not_required')),
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 last_operation TEXT NOT NULL,
 CHECK((document_ciphertext IS NULL AND document_type IS NULL) OR (document_ciphertext IS NOT NULL AND document_type IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_customer_request_workflow_scope ON customer_request_workflow(tenant_id,branch_id,pop_id);
