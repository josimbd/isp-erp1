import type {StaffSession} from "./auth.server";

type StaffIdColumn="a.staff_id"|"s.id"|"p.staff_id"|"e.staff_id"|"x.staff_id"|"payroll.staff_id"|"hrm_final_settlements.staff_id";

// A scoped administrator has the same Branch/POP restriction as other staff.
export function hrmFinanceScope(actor:StaffSession,column:StaffIdColumn){
 const global=actor.role==="admin"||actor.role==="super_admin";
 return {
  sql:`((?=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?)) OR EXISTS(
   SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer
   ON viewer.branch_id IS member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
   WHERE member.staff_id=${column} AND viewer.staff_id=?))`,
  args:[global?1:0,actor.staffId,actor.staffId]
 };
}
