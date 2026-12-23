/**
 * The notice a member can paste for the people they record (keeper-consent
 * KW-1): when to offer it, and what it says. Pure TypeScript, no DOM.
 */

import { RECORDING_NOTICE_LINK, RECORDING_NOTICE_MAX_LENGTH, type GetMeetingPrefsResponse } from "@saas/contracts/meetings";

// --- What it says ---------------------------------------------------------------

/**
 * Ours, by language: what it does, then what comes before the participants'
 * link. Every word must stay true (KW-B): the audio is deleted once it is
 * written down, or after Stop when its speakers are told apart (KV-8).
 */
const TEXTS: Readonly<Record<string, readonly [says: string, link: string]>> = {
  en: ["I'm using {app} to take notes. It records audio to write a transcript, and the audio is then deleted.", "See or stop it:"],
  da: ["Jeg bruger {app} til at tage noter. Den optager lyd for at skrive en udskrift, og lyden slettes derefter.", "Se eller stop optagelsen:"],
  de: ["Ich benutze {app} für Notizen. Es nimmt Ton auf, um ein Transkript zu schreiben, und löscht die Aufnahme danach.", "Ansehen oder stoppen:"],
  es: ["Estoy usando {app} para tomar notas. Graba el audio para escribir una transcripción y después lo borra.", "Ver o detener la grabación:"],
  fi: ["Käytän muistiinpanoihin sovellusta {app}. Se nauhoittaa ääntä litterointia varten, ja ääni poistetaan sen jälkeen.", "Katso tai pysäytä nauhoitus:"],
  fr: ["J'utilise {app} pour prendre des notes. L'audio est enregistré pour écrire une transcription, puis supprimé.", "Voir ou arrêter l'enregistrement :"],
  hi: ["यहाँ नोट्स {app} से लिए जा रहे हैं। यह ट्रांसक्रिप्ट लिखने के लिए ऑडियो रिकॉर्ड करता है और उसके बाद ऑडियो मिटा दिया जाता है।", "रिकॉर्डिंग देखें या रोकें:"],
  id: ["Saya memakai {app} untuk mencatat. Audio direkam untuk membuat transkrip, lalu dihapus.", "Lihat atau hentikan rekaman:"],
  it: ["Uso {app} per prendere appunti. Registra l'audio per scrivere una trascrizione, poi l'audio viene eliminato.", "Vedi o ferma la registrazione:"],
  ja: ["メモを取るために {app} を使っています。文字起こしのために音声を録音し、音声はその後削除されます。", "録音の確認・停止:"],
  ko: ["메모를 위해 {app}을(를) 사용하고 있습니다. 대화 내용을 글로 옮기기 위해 음성을 녹음하며, 음성은 이후 삭제됩니다.", "녹음 확인 또는 중지:"],
  nl: ["Ik gebruik {app} om notities te maken. Het neemt audio op om een transcript te schrijven en verwijdert de audio daarna.", "Bekijk of stop de opname:"],
  no: ["Jeg bruker {app} til å ta notater. Den tar opp lyd for å skrive en utskrift, og lyden slettes etterpå.", "Se eller stopp opptaket:"],
  pl: ["Używam {app} do robienia notatek. Nagrywa dźwięk, aby zapisać transkrypcję, a potem dźwięk jest usuwany.", "Zobacz lub zatrzymaj nagrywanie:"],
  pt: ["Estou usando o {app} para tomar notas. Ele grava o áudio para escrever uma transcrição e depois o áudio é apagado.", "Ver ou parar a gravação:"],
  ru: ["Я использую {app} для заметок. Приложение записывает звук, чтобы сделать расшифровку, после чего звук удаляется.", "Посмотреть или остановить запись:"],
  sv: ["Jag använder {app} för att anteckna. Den spelar in ljud för att skriva en utskrift, och ljudet raderas sedan.", "Se eller stoppa inspelningen:"],
  tr: ["Not almak için {app} kullanıyorum. Döküm yazmak için ses kaydeder ve ses daha sonra silinir.", "Kaydı gör veya durdur:"],
  uk: ["Я використовую {app} для нотаток. Застосунок записує звук, щоб зробити розшифровку, після чого звук видаляється.", "Переглянути або зупинити запис:"],
  zh: ["我正在使用 {app} 做笔记。它会录音以生成文字记录，之后录音会被删除。", "查看或停止录音："],
};

/** KY-1: after the notice, ours or theirs, while slides are kept. In the languages above. */
const SLIDES: Readonly<Record<string, string>> = {
  en: "Pictures of the slides shown are kept too.",
  da: "Billeder af de viste slides gemmes også.",
  de: "Auch Bilder der gezeigten Folien werden gespeichert.",
  es: "También se guardan imágenes de las diapositivas que se muestran.",
  fi: "Myös näytettävistä dioista tallennetaan kuvat.",
  fr: "Des images des diapositives affichées sont aussi conservées.",
  hi: "दिखाई गई स्लाइड की तस्वीरें भी रखी जाती हैं।",
  id: "Gambar slide yang ditampilkan juga disimpan.",
  it: "Vengono conservate anche le immagini delle slide mostrate.",
  ja: "表示されたスライドの画像も保存されます。",
  ko: "화면에 표시된 슬라이드의 이미지도 저장됩니다.",
  nl: "Ook afbeeldingen van de getoonde dia's worden bewaard.",
  no: "Bilder av lysbildene som vises, lagres også.",
  pl: "Zapisywane są też obrazy pokazywanych slajdów.",
  pt: "As imagens dos slides exibidos também são guardadas.",
  ru: "Изображения показанных слайдов тоже сохраняются.",
  sv: "Bilder av de presentationsbilder som visas sparas också.",
  tr: "Gösterilen slaytların görüntüleri de saklanır.",
  uk: "Зображення показаних слайдів також зберігаються.",
  zh: "展示的幻灯片画面也会被保存。",
};

/** The first of these languages we have a text in: `pt-BR` finds `pt`; else English. */
export function noticeLanguage(...wanted: ReadonlyArray<string | null | undefined>): string {
  for (const tag of wanted) {
    const code = tag?.toLowerCase().split("-")[0];
    if (code && Object.hasOwn(TEXTS, code)) return code;
  }
  return "en";
}

export interface NoticeWords {
  /** The workspace's own text, which goes before the member's. */
  workspace: string | null | undefined;
  own: string | null | undefined;
  /** The meeting's language, the member's, the browser's: the first known one, for our text. */
  languages: ReadonlyArray<string | null | undefined>;
  app: string;
  /** Where the people in the meeting see the recording and can stop it; null while there is none. */
  link: string | null;
  /** KY-1: slides are kept too. */
  slides?: boolean;
}

/** The notice, ready to paste. */
export function noticeText({ workspace, own, languages, app, link, slides = false }: NoticeWords): string {
  const written = workspace?.trim() || own?.trim();
  const language = noticeLanguage(...languages);
  const also = slides ? ` ${SLIDES[language]!}` : "";
  if (written) {
    if (written.includes(RECORDING_NOTICE_LINK)) return written.split(RECORDING_NOTICE_LINK).join(link ?? "").trim() + also;
    return link ? `${written}${also} ${link}` : written + also;
  }
  const [says, before] = TEXTS[language]!;
  const text = says.replace("{app}", app) + also;
  return link ? `${text} ${before} ${link}` : text;
}

/** Why a text cannot be saved, or null. */
export function noticeProblem(text: string): string | null {
  return text.length > RECORDING_NOTICE_MAX_LENGTH ? `That's ${text.length} characters. Keep it to ${RECORDING_NOTICE_MAX_LENGTH}.` : null;
}

// --- When it is offered -----------------------------------------------------------

/** Pages whose meeting was started from a call the desktop app noticed, in this window. */
const calls = new Set<string>();

export function noteCall(pageId: string): void {
  calls.add(pageId);
}

export function isCall(pageId: string): boolean {
  return calls.has(pageId);
}

/** Whether a recording looks like one of other people: a call, or an event with someone else in it. */
export function withOthers(meeting: {
  /** The call's (or a tab's) sound is recorded, or the app noticed a call. */
  call: boolean;
  attendees: ReadonlyArray<{ name: string | null; email: string | null }>;
  myEmail: string | null | undefined;
}): boolean {
  const mine = meeting.myEmail?.toLowerCase();
  return meeting.call || meeting.attendees.some((a) => !mine || a.email?.toLowerCase() !== mine);
}

/**
 * Whether to offer it. A workspace that requires it has it offered at every
 * recording: the app cannot tell who is in the room.
 */
export function offersNotice(prefs: GetMeetingPrefsResponse | undefined, others: boolean): boolean {
  if (prefs?.workspace?.noticeRequired) return true;
  return others && prefs?.prefs.noticeOffer !== false;
}
