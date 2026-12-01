/** Only the established workload view is deep-linkable. Unknown values keep the existing weekly default. */
export function initialSuperAdminView(search: string): "week" | "workload" {
  const params = new URLSearchParams(search);
  const values = params.getAll("view");
  return values.length === 1 && values[0] === "workload" ? "workload" : "week";
}
