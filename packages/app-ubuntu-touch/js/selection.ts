// What was ticked in the file browser, across folders, in the order it was
// ticked. A folder stands for all that is in it, so nothing inside a ticked
// folder is ticked a second time.

export interface Picked {
  path: string;
  name: string;
  folder: boolean;
  size: number;
}

const inside = (path: string, folder: string) =>
  path.startsWith(folder.endsWith('/') ? folder : folder + '/');

/** `itself`: ticked. `within`: in a folder that is, and goes with it. */
export function pickedAs(picked: readonly Picked[], path: string): 'itself' | 'within' | 'no' {
  if (picked.some((p) => p.path === path)) return 'itself';
  return picked.some((p) => p.folder && inside(path, p.path)) ? 'within' : 'no';
}

/** The list after a tap on the tick of `item`. */
export function withToggled(picked: readonly Picked[], item: Picked): Picked[] {
  const as = pickedAs(picked, item.path);
  if (as === 'itself') return picked.filter((p) => p.path !== item.path);
  if (as === 'within') return [...picked];
  const { path, name, folder, size } = item;
  return [
    ...picked.filter((p) => !(folder && inside(p.path, path))),
    { path, name, folder, size },
  ];
}
