export type AdultSignupIssue = 'required' | 'invalid' | 'underage';

/** Validate the local 18+ signup gate without persisting the birth date. */
export function getAdultSignupIssue(birthDate: string, today = new Date()): AdultSignupIssue | null {
  if (!birthDate) return 'required';

  const parts = birthDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return 'invalid';

  const [year, month, day] = parts;
  const date = new Date(year, month - 1, day);
  const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
    || date > todayDate
  ) return 'invalid';

  const cutoffYear = todayDate.getFullYear() - 18;
  const lastDayOfCutoffMonth = new Date(cutoffYear, todayDate.getMonth() + 1, 0).getDate();
  const eighteenthBirthday = new Date(
    cutoffYear,
    todayDate.getMonth(),
    Math.min(todayDate.getDate(), lastDayOfCutoffMonth),
  );

  return date > eighteenthBirthday ? 'underage' : null;
}
