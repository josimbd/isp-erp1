/** Bind the authenticated viewer's staff ID. The outer staff row is aliased s. */
export const PAYMENT_STAFF_SCOPE_SQL = `EXISTS (
  SELECT 1 FROM enterprise_staff_scopes viewer JOIN enterprise_staff_scopes member
    ON member.branch_id IS viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id)
  WHERE viewer.staff_id=? AND member.staff_id=s.id
)`;

export function paymentStaffDirectorySql(adminScope: boolean) {
  return `SELECT s.id,s.name FROM staff s WHERE s.is_active=1
    ${adminScope ? "" : "AND " + PAYMENT_STAFF_SCOPE_SQL}
    ORDER BY s.name COLLATE NOCASE,s.id`;
}
