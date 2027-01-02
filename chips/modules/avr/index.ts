// Made by chips/scripts/avr-table.ts from Microchip's device packs (the one each table names):
// https://packs.download.microchip.com/
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr.ts';

/** Each line: its name, its part numbers, and its family's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ family: Family }>][] = [
  ['ATmega808/1608/3208/4808', 'ATmega808-A* ATmega808-M* ATmega808-X* ATmega1608-A* ATmega1608-M* ATmega1608-X* ATmega3208-A* ATmega3208-M* ATmega3208-X* ATmega4808-A* ATmega4808-M* ATmega4808-X*', () => import('./mega0.ts')],
  ['ATmega809/1609/3209/4809', 'ATmega809-A* ATmega809-M* ATmega1609-A* ATmega1609-M* ATmega3209-A* ATmega3209-M* ATmega4809-A* ATmega4809-M* ATmega4809-P*', () => import('./mega0.ts')],
  ['ATtiny202/402', 'ATtiny202-SS* ATtiny402-SS*', () => import('./tiny0-8.ts')],
  ['ATtiny204/404', 'ATtiny204-SS* ATtiny404-SS*', () => import('./tiny0.ts')],
  ['ATtiny406/806/1606', 'ATtiny406-M* ATtiny406-S* ATtiny806-M* ATtiny806-S* ATtiny1606-M* ATtiny1606-S*', () => import('./tiny0.ts')],
  ['ATtiny804/1604', 'ATtiny804-SS* ATtiny1604-SS*', () => import('./tiny0.ts')],
  ['ATtiny807/1607', 'ATtiny807-M* ATtiny1607-M*', () => import('./tiny0.ts')],
  ['ATtiny212/412', 'ATtiny212-SS* ATtiny412-SS*', () => import('./tiny1-8.ts')],
  ['ATtiny214/414', 'ATtiny214-SS* ATtiny414-SS*', () => import('./tiny1.ts')],
  ['ATtiny416', 'ATtiny416-M* ATtiny416-S*', () => import('./tiny1.ts')],
  ['ATtiny417/817', 'ATtiny417-M* ATtiny817-M*', () => import('./tiny1.ts')],
  ['ATtiny814', 'ATtiny814-SS*', () => import('./tiny1.ts')],
  ['ATtiny816', 'ATtiny816-M* ATtiny816-S*', () => import('./tiny1.ts')],
  ['ATtiny1614', 'ATtiny1614-SS*', () => import('./tiny1.ts')],
  ['ATtiny1616/3216', 'ATtiny1616-M* ATtiny1616-S* ATtiny3216-M* ATtiny3216-S*', () => import('./tiny1.ts')],
  ['ATtiny1617/3217', 'ATtiny1617-M* ATtiny3217-M*', () => import('./tiny1.ts')],
  ['ATtiny424/824/1624/3224', 'ATtiny424-SS* ATtiny424-X* ATtiny824-SS* ATtiny824-X* ATtiny1624-SS* ATtiny1624-X* ATtiny3224-SS* ATtiny3224-X*', () => import('./tiny2.ts')],
  ['ATtiny426/826/1626/3226', 'ATtiny426-M* ATtiny426-S* ATtiny426-X* ATtiny826-M* ATtiny826-S* ATtiny826-X* ATtiny1626-M* ATtiny1626-S* ATtiny1626-X* ATtiny3226-M* ATtiny3226-S* ATtiny3226-X*', () => import('./tiny2.ts')],
  ['ATtiny427/827/1627/3227', 'ATtiny427-M* ATtiny827-M* ATtiny1627-M* ATtiny3227-M*', () => import('./tiny2.ts')],
  ['AVR32/64/128DA28', 'AVR32DA28*SO* AVR32DA28*SP* AVR32DA28*SS* AVR32DA28S*SP* AVR64DA28*SO* AVR64DA28*SP* AVR64DA28*SS* AVR64DA28S*SP* AVR128DA28*SO* AVR128DA28*SP* AVR128DA28*SS* AVR128DA28S*SP*', () => import('./da.ts')],
  ['AVR32/64/128DA32', 'AVR32DA32*PT* AVR32DA32*RXB* AVR32DA32S*PT* AVR32DA32S*RXB* AVR64DA32*PT* AVR64DA32*RXB* AVR64DA32S*PT* AVR64DA32S*RXB* AVR128DA32*PT* AVR128DA32*RXB* AVR128DA32S*PT* AVR128DA32S*RXB*', () => import('./da.ts')],
  ['AVR32DA48', 'AVR32DA48*6LX* AVR32DA48*PT* AVR32DA48S*6LX* AVR32DA48S*PT*', () => import('./da.ts')],
  ['AVR64/128DA48', 'AVR64DA48*6LX* AVR64DA48*PT* AVR64DA48S*6LX* AVR64DA48S*PT* AVR128DA48*6LX* AVR128DA48*PT* AVR128DA48S*6LX* AVR128DA48S*PT*', () => import('./da.ts')],
  ['AVR64/128DA64', 'AVR64DA64*MR* AVR64DA64*PT* AVR64DA64S*MR* AVR64DA64S*PT* AVR128DA64*MR* AVR128DA64*PT* AVR128DA64S*MR* AVR128DA64S*PT*', () => import('./da.ts')],
  ['AVR32/64/128DB28', 'AVR32DB28*SO* AVR32DB28*SP* AVR32DB28*SS* AVR64DB28*SO* AVR64DB28*SP* AVR64DB28*SS* AVR128DB28*SO* AVR128DB28*SP* AVR128DB28*SS*', () => import('./db.ts')],
  ['AVR32/64/128DB32', 'AVR32DB32*PT* AVR32DB32*RXB* AVR64DB32*PT* AVR64DB32*RXB* AVR128DB32*PT* AVR128DB32*RXB*', () => import('./db.ts')],
  ['AVR32/64/128DB48', 'AVR32DB48*6LX* AVR32DB48*PT* AVR64DB48*6LX* AVR64DB48*PT* AVR128DB48*6LX* AVR128DB48*PT*', () => import('./db.ts')],
  ['AVR64/128DB64', 'AVR64DB64*MR* AVR64DB64*PT* AVR128DB64*MR* AVR128DB64*PT*', () => import('./db.ts')],
  ['AVR16/32/64DD14', 'AVR16DD14*SL* AVR32DD14*SL* AVR64DD14*SL*', () => import('./dd.ts')],
  ['AVR16/32/64DD20', 'AVR16DD20*REB* AVR16DD20*SO* AVR32DD20*REB* AVR32DD20*SO* AVR64DD20*REB* AVR64DD20*SO*', () => import('./dd.ts')],
  ['AVR16/32/64DD28', 'AVR16DD28*SO* AVR16DD28*SP* AVR16DD28*SS* AVR16DD28*STX* AVR32DD28*SO* AVR32DD28*SP* AVR32DD28*SS* AVR32DD28*STX* AVR64DD28*SO* AVR64DD28*SP* AVR64DD28*SS* AVR64DD28*STX*', () => import('./dd.ts')],
  ['AVR16/32/64DD32', 'AVR16DD32*PT* AVR16DD32*RXB* AVR32DD32*PT* AVR32DD32*RXB* AVR64DD32*PT* AVR64DD32*RXB*', () => import('./dd.ts')],
  ['AVR16/32DU14', 'AVR16DU14*SL* AVR32DU14*SL*', () => import('./du.ts')],
  ['AVR16/32DU20', 'AVR16DU20*REB* AVR16DU20*SS* AVR32DU20*REB* AVR32DU20*SS*', () => import('./du.ts')],
  ['AVR16/32/64DU28', 'AVR16DU28*SP* AVR16DU28*SS* AVR16DU28*STX* AVR32DU28*SP* AVR32DU28*SS* AVR32DU28*STX* AVR64DU28*SP* AVR64DU28*SS* AVR64DU28*STX*', () => import('./du.ts')],
  ['AVR16/32/64DU32', 'AVR16DU32*PT* AVR16DU32*RXB* AVR32DU32*PT* AVR32DU32*RXB* AVR64DU32*PT* AVR64DU32*RXB*', () => import('./du.ts')],
  ['AVR16/32/64EA28', 'AVR16EA28*SP* AVR16EA28*SS* AVR16EA28*STX* AVR32EA28*SP* AVR32EA28*SS* AVR32EA28*STX* AVR64EA28*SP* AVR64EA28*SS* AVR64EA28*STX*', () => import('./ea.ts')],
  ['AVR16/32/64EA32', 'AVR16EA32*PT* AVR16EA32*RXB* AVR32EA32*PT* AVR32EA32*RXB* AVR64EA32*PT* AVR64EA32*RXB*', () => import('./ea.ts')],
  ['AVR16/32/64EA48', 'AVR16EA48*6LX* AVR16EA48*PT* AVR32EA48*6LX* AVR32EA48*PT* AVR64EA48*6LX* AVR64EA48*PT*', () => import('./ea.ts')],
  ['AVR16/32EB14', 'AVR16EB14*SL* AVR16EB14*ST* AVR32EB14*SL* AVR32EB14*ST*', () => import('./eb.ts')],
  ['AVR16/32EB20', 'AVR16EB20*REB* AVR16EB20*SS* AVR32EB20*REB* AVR32EB20*SS*', () => import('./eb.ts')],
  ['AVR16/32EB28', 'AVR16EB28*SP* AVR16EB28*SS* AVR16EB28*STX* AVR32EB28*SP* AVR32EB28*SS* AVR32EB28*STX*', () => import('./eb.ts')],
  ['AVR16/32EB32', 'AVR16EB32*PT* AVR16EB32*RXB* AVR32EB32*PT* AVR32EB32*RXB*', () => import('./eb.ts')],
];
