// For the type check only. The Android app's files that run here import its
// own `./native`, and the bundle gives them this app's: what the two have in
// common has to be the same.

import type * as theirs from '../../app-mobile/src/native';
import * as ours from './native';

export const same: Pick<typeof theirs, keyof typeof ours> = ours;
