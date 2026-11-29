import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { directionForLanguage, getStoredLanguage, type Language } from '@/lib/i18n';
import { supabase } from '@/lib/supabase';

export const COMMUNITY_GUIDELINES_VERSION = '2026-11-v1';

const copy: Record<Exclude<Language, 'ary'>, {
  title: string;
  intro: string;
  rules: string[];
  report: string;
  accept: string;
  checkbox: string;
  terms: string;
  privacy: string;
  retry: string;
  saveError: string;
}> = {
  ar: {
    title: 'قواعد مجتمع Deep-Signal',
    intro: 'قبل ما تنشر أو تراسل أو تشارك محتوى، راجع قواعد السلامة التالية:',
    rules: [
      'ممنوع التهديد والتحرش والتنمر وخطاب الكراهية أو استهداف شخص بالإساءة.',
      'ممنوع المحتوى غير القانوني، استغلال الأطفال، أو مشاركة صور ومعلومات خاصة بلا إذن.',
      'ممنوع انتحال الهوية والاحتيال والرسائل المزعجة أو نشر روابط ضارة.',
      'استعمل أدوات التبليغ والحظر. قد تتم مراجعة المحتوى وإزالته أو تقييد الحساب عند مخالفة القواعد.',
    ],
    report: 'تنطبق القواعد على المنشورات والتعليقات والقصص والرسائل والغرف الصوتية.',
    accept: 'أوافق وأتابع',
    checkbox: 'قرأت قواعد المجتمع وأوافق على الالتزام بها.',
    terms: 'الشروط وقواعد المجتمع',
    privacy: 'سياسة الخصوصية',
    retry: 'جارٍ الحفظ…',
    saveError: 'تعذر حفظ موافقتك. تحقق من الاتصال وحاول مرة أخرى.',
  },
  fr: {
    title: 'Règles de la communauté Deep-Signal',
    intro: 'Avant de publier, d’envoyer un message ou de partager du contenu, consultez ces règles :',
    rules: [
      'Les menaces, le harcèlement, l’intimidation, les discours haineux et les attaques ciblées sont interdits.',
      'Les contenus illégaux, l’exploitation des mineurs et le partage sans autorisation d’images ou d’informations privées sont interdits.',
      'L’usurpation d’identité, la fraude, le spam et les liens malveillants sont interdits.',
      'Utilisez les outils de signalement et de blocage. Le contenu peut être examiné et supprimé, et un compte peut être limité en cas d’infraction.',
    ],
    report: 'Ces règles couvrent les publications, commentaires, stories, messages et salons vocaux.',
    accept: 'Accepter et continuer',
    checkbox: 'J’ai lu et j’accepte les règles de la communauté.',
    terms: 'Conditions et règles de la communauté',
    privacy: 'Politique de confidentialité',
    retry: 'Enregistrement…',
    saveError: 'Impossible d’enregistrer votre accord. Vérifiez la connexion et réessayez.',
  },
  en: {
    title: 'Deep-Signal Community Rules',
    intro: 'Before posting, messaging, or sharing content, review these safety rules:',
    rules: [
      'Threats, harassment, bullying, hate speech, and targeted abuse are prohibited.',
      'Illegal content, child exploitation, and sharing private images or information without permission are prohibited.',
      'Impersonation, fraud, spam, and harmful links are prohibited.',
      'Use the report and block tools. Content may be reviewed and removed, and accounts may be restricted for violations.',
    ],
    report: 'These rules apply to posts, comments, stories, messages, and voice rooms.',
    accept: 'Agree and continue',
    checkbox: 'I have read and agree to follow the community rules.',
    terms: 'Terms and community rules',
    privacy: 'Privacy policy',
    retry: 'Saving…',
    saveError: 'We could not save your agreement. Check your connection and try again.',
  },
};

export default function CommunityGuidelinesGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const language = getStoredLanguage();
  const t = copy[language === 'ary' ? 'ar' : language] ?? copy.en;
  const [accepted, setAccepted] = useState(
    () => !user || user.user_metadata?.community_guidelines_version === COMMUNITY_GUIDELINES_VERSION,
  );
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (accepted || !user) return children;

  const saveAcceptance = async () => {
    if (!checked || saving) return;
    setSaving(true);
    setError('');
    const { error: updateError } = await supabase.auth.updateUser({
      data: {
        ...user.user_metadata,
        community_guidelines_version: COMMUNITY_GUIDELINES_VERSION,
        community_guidelines_accepted_at: new Date().toISOString(),
      },
    });
    setSaving(false);
    if (updateError) {
      console.error('Community rules acceptance could not be saved:', updateError.code);
      setError(t.saveError);
      return;
    }
    setAccepted(true);
  };

  return (
    <main dir={directionForLanguage(language)} lang={language} className="grid min-h-[100dvh] place-items-center bg-[var(--bg-base)] px-4 py-8 text-white">
      <section aria-labelledby="community-guidelines-title" className="w-full max-w-xl rounded-3xl border border-violet-400/20 bg-[var(--surface)] p-5 shadow-[0_0_48px_rgba(139,92,246,0.12)] sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--accent)]">Deep-Signal · {COMMUNITY_GUIDELINES_VERSION}</p>
        <h1 id="community-guidelines-title" className="mt-3 text-2xl font-bold">{t.title}</h1>
        <p className="mt-3 text-sm leading-7 text-white/65">{t.intro}</p>
        <ul className="mt-4 list-disc space-y-3 pe-5 text-sm leading-7 text-white/80">
          {t.rules.map((rule) => <li key={rule}>{rule}</li>)}
        </ul>
        <p className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs leading-6 text-white/55">{t.report}</p>
        <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs">
          <Link to="/terms" className="text-violet-300 underline underline-offset-4">{t.terms}</Link>
          <Link to="/privacy" className="text-violet-300 underline underline-offset-4">{t.privacy}</Link>
        </div>
        <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-sm leading-6 text-white/80">
          <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-violet-500" />
          <span>{t.checkbox}</span>
        </label>
        {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
        <button type="button" onClick={() => void saveAcceptance()} disabled={!checked || saving} className="mt-4 w-full rounded-xl bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-[var(--accent-foreground)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50">
          {saving ? t.retry : t.accept}
        </button>
      </section>
    </main>
  );
}
