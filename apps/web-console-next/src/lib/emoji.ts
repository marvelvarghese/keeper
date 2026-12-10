/**
 * The page icon picker's emoji: a small, fixed set of common ones, so the
 * picker needs no emoji dataset. Page icons are the user's emoji; the app's
 * own copy has none.
 */
export const PAGE_EMOJI: readonly string[] = [
  "📄", "📝", "📓", "📔", "📒", "📚", "📖", "🔖", "📌", "📎",
  "🗂️", "📁", "🗃️", "📅", "🗓️", "📊", "📈", "📋", "✅", "☑️",
  "💡", "🧠", "🎯", "🚀", "⭐", "🔥", "✨", "⚡", "🌱", "🌍",
  "🏠", "🏢", "🏗️", "🛠️", "⚙️", "🔧", "🧪", "🔬", "💻", "📱",
  "🎨", "🎵", "🎬", "📷", "✏️", "🖊️", "💬", "📣", "📨", "🔒",
  "❤️", "💙", "💚", "💛", "🧡", "💜", "🖤", "🤍", "🙂", "😀",
  "🤔", "👋", "👍", "🙌", "👀", "🎉", "🎁", "☕", "🍎", "🍕",
  "🐶", "🐱", "🦊", "🐻", "🐼", "🌸", "🌻", "🌙", "☀️", "🌈",
];

/** One at random, for "Add icon". */
export function randomEmoji(random: () => number = Math.random): string {
  return PAGE_EMOJI[Math.floor(random() * PAGE_EMOJI.length) % PAGE_EMOJI.length]!;
}
