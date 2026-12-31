// What another app shared with this one, as something to send.

import type { Picked } from './selection';
import type { Sent } from './sending';

export interface SharedItem {
  /** Of a file, or a link; or ''. */
  url: string;
  text: string;
}

interface Files {
  at(url: string): Partial<Picked>;
}

/**
 * Files go as files, and links and texts as a message. Null if nothing of it
 * can be sent: a file that is gone, or an item with nothing in it.
 */
export function sharedToSend(items: readonly SharedItem[], files: Files): Sent | null {
  const picked: Picked[] = [];
  const texts: string[] = [];
  for (const { url, text } of items) {
    if (url.startsWith('file:')) {
      const { path, name, folder, size } = files.at(url);
      // Some of them only would look like all of them.
      if (!path) return null;
      picked.push({ path, name: name!, folder: !!folder, size: size! });
      continue;
    }
    // A link often comes with the title of its page.
    const said = [text.trim(), text.includes(url) ? '' : url].filter((part) => part !== '');
    if (said.length > 0) texts.push(said.join('\n'));
  }
  if (picked.length > 0) return { items: picked };
  return texts.length > 0 ? { text: texts.join('\n\n') } : null;
}
