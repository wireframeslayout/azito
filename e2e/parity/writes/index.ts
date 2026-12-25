import type { Write } from '../types';
import { serverWrites } from './servers';
import { windowWrites } from './windows';
import { fileWrites } from './files';
import { settingsWrites } from './settings';
import { projectWrites } from './projects';

export const WRITES: Write[] = [...projectWrites, ...settingsWrites, ...serverWrites, ...windowWrites, ...fileWrites];
