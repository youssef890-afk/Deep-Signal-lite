import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { directionForLanguage, getStoredLanguage, type Language } from '@/lib/i18n';
import { translateAuth } from '@/i18n/auth';

type Props = {
  kind: 'terms' | 'privacy';
};

type LegalContent = { title: string; intro: string; sections: string[]; placeholder?: string };

const legalCopy: Record<Exclude<Language, 'ary'>, Record<Props['kind'], LegalContent>> = {
  ar: {
    terms: {
      title: 'شروط الاستخدام وقواعد المجتمع',
      intro: 'استخدم Deep-Signal باحترام وبما يوافق القانون. تنطبق القواعد التالية على المنشورات والتعليقات والقصص والرسائل والغرف الصوتية.',
      sections: [
        'احترم الآخرين. يُمنع التهديد والتحرش والتنمر وخطاب الكراهية أو استهداف شخص بالإساءة.',
        'يُمنع المحتوى غير القانوني، واستغلال الأطفال، ومشاركة صور أو معلومات خاصة بلا إذن.',
        'يُمنع انتحال الهوية والاحتيال والرسائل المزعجة والروابط الضارة.',
        'يمكنك الإبلاغ عن المحتوى أو حظر المستخدم من أدوات الأمان. قد تتم مراجعة البلاغات وإزالة المحتوى أو تقييد الحساب عند مخالفة القواعد.',
        'أنت مسؤول عن المحتوى الذي تنشره وعن امتلاك الإذن اللازم لمشاركته.',
      ],
    },
    privacy: {
      title: 'سياسة الخصوصية',
      intro: '',
      sections: [],
      placeholder: 'تفاصيل سياسة الخصوصية الرسمية قيد الإعداد، ويجب نشرها قبل إطلاق التطبيق على Google Play.',
    },
  },
  fr: {
    terms: {
      title: 'Conditions d’utilisation et règles de la communauté',
      intro: 'Utilisez Deep-Signal avec respect et dans le respect de la loi. Ces règles couvrent les publications, commentaires, stories, messages et salons vocaux.',
      sections: [
        'Respectez les autres. Les menaces, le harcèlement, l’intimidation, les discours haineux et les attaques ciblées sont interdits.',
        'Les contenus illégaux, l’exploitation des enfants et le partage sans autorisation d’images ou d’informations privées sont interdits.',
        'L’usurpation d’identité, la fraude, le spam et les liens malveillants sont interdits.',
        'Vous pouvez signaler un contenu ou bloquer un utilisateur. Les signalements peuvent être examinés et le contenu supprimé ou le compte limité en cas d’infraction.',
        'Vous êtes responsable du contenu publié et des autorisations nécessaires à son partage.',
      ],
    },
    privacy: {
      title: 'Politique de confidentialité',
      intro: '',
      sections: [],
      placeholder: 'La politique de confidentialité officielle est en préparation et doit être publiée avant la sortie sur Google Play.',
    },
  },
  en: {
    terms: {
      title: 'Terms of Use and Community Rules',
      intro: 'Use Deep-Signal respectfully and lawfully. These rules apply to posts, comments, stories, messages, and voice rooms.',
      sections: [
        'Respect others. Threats, harassment, bullying, hate speech, and targeted abuse are prohibited.',
        'Illegal content, child exploitation, and sharing private images or information without permission are prohibited.',
        'Impersonation, fraud, spam, and harmful links are prohibited.',
        'You can report content or block a user with the safety tools. Reports may be reviewed, and content may be removed or accounts restricted for violations.',
        'You are responsible for the content you post and for having permission to share it.',
      ],
    },
    privacy: {
      title: 'Privacy Policy',
      intro: '',
      sections: [],
      placeholder: 'The complete privacy policy is being prepared and must be published before release on Google Play.',
    },
  },
};

export default function LegalPage({ kind }: Props) {
  const language = getStoredLanguage();
  const copy = legalCopy[language === 'ary' ? 'ar' : language][kind];

  return (
    <main dir={directionForLanguage(language)} lang={language} className="relative flex min-h-[100dvh] items-center justify-center overflow-x-clip bg-[var(--bg)] px-4 py-8 text-[var(--text)]">
      <div aria-hidden="true" className="welcome-ambient pointer-events-none absolute inset-0" />
      <section className="welcome-glass-card relative z-10 w-full max-w-2xl rounded-[28px] border border-[var(--text)]/10 p-6 shadow-2xl backdrop-blur-xl sm:p-9">
        <Link
          to="/login"
          className="mb-8 inline-flex min-h-11 items-center gap-2 rounded-full border border-[var(--text)]/15 px-4 text-sm font-medium text-[var(--text)]/80 transition hover:border-[var(--accent)]/55 hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <ArrowRight aria-hidden="true" className="h-4 w-4" />
          {translateAuth(language, 'backToLogin')}
        </Link>
        <h1 className="text-2xl font-bold sm:text-3xl">{copy.title}</h1>
        <p className="mt-4 text-sm leading-7 text-[var(--text)]/75 sm:text-base">{copy.intro || copy.placeholder}</p>
        {copy.sections.length > 0 && <ul className="mt-5 list-disc space-y-3 pe-5 text-sm leading-7 text-[var(--text)]/80 sm:text-base">{copy.sections.map((section) => <li key={section}>{section}</li>)}</ul>}
      </section>
    </main>
  );
}
