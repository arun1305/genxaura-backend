/** Whole years between `dob` and now (birthday-aware). Returns NaN for invalid dates. */
export function calculateAge(dob: Date | string): number {
  const birth = new Date(dob);
  if (isNaN(birth.getTime())) return NaN;

  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) {
    age--;
  }
  return age;
}
