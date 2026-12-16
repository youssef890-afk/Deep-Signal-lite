export type SignupAgeBand = 'minor' | 'adult' | 'underage';
export type SignupAgeIssue = 'required' | 'invalid' | 'underage';

export function getMaximumBirthDate(today = new Date(), minimumAge = 13): string {
  const maximum = new Date(Date.UTC(
    today.getFullYear() - minimumAge,
    today.getMonth(),
    today.getDate(),
  ));
  return [
    maximum.getUTCFullYear().toString().padStart(4, '0'),
    (maximum.getUTCMonth() + 1).toString().padStart(2, '0'),
    maximum.getUTCDate().toString().padStart(2, '0'),
  ].join('-');
}

function parseBirthDate(value: string): Date | null {
  const parts = value.split('-').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return null;
  const [year, month, day] = parts;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) return null;
  return date;
}

export function getSignupAgeBand(birthDate: string, today = new Date()): SignupAgeBand | null {
  const birth = parseBirthDate(birthDate);
  if (!birth) return null;
  const todayUtc = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  if (birth > todayUtc) return null;

  const thirteenthBirthday = new Date(Date.UTC(
    birth.getUTCFullYear() + 13,
    birth.getUTCMonth(),
    birth.getUTCDate(),
  ));
  if (todayUtc < thirteenthBirthday) return 'underage';

  const eighteenthBirthday = new Date(Date.UTC(
    birth.getUTCFullYear() + 18,
    birth.getUTCMonth(),
    birth.getUTCDate(),
  ));
  return todayUtc < eighteenthBirthday ? 'minor' : 'adult';
}

export function getSignupAgeIssue(birthDate: string, today = new Date()): SignupAgeIssue | null {
  if (!birthDate) return 'required';
  const ageBand = getSignupAgeBand(birthDate, today);
  if (!ageBand) return 'invalid';
  return ageBand === 'underage' ? 'underage' : null;
}
