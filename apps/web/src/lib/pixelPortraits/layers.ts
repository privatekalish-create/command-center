import type {
  AccessoryId,
  EyeStyleId,
  HairStyleId,
  OutfitId,
} from './types.js';
import { PORTRAIT_NATIVE_SIZE } from './types.js';

/**
 * ============================================================================
 * 16-Bit SNES/GBA 48x48 Portrait Layer Format & Token Legend
 * ============================================================================
 *
 * Every layer stamps a rectangular grid of ASCII pixel tokens onto a 48x48
 * indexed character buffer (`0..47` x `0..47`).
 *
 * Token -> Palette Color Index Mapping:
 *   '.' : Transparent (leave underlying pixel untouched)
 *   'O' : slots.outline      (1px dark ink outline, e.g. #0c0d14)
 *   'B' : slots.bgDark       (backdrop primary fill)
 *   'b' : slots.bgRim        (backdrop RPG frame bevel / subtle glow)
 *   'S' : slots.skinShadow   (neck shadow, jawline, ear recess)
 *   's' : slots.skinMid      (base skin tone)
 *   'h' : slots.skinLight    (cheekbone, forehead, nose bridge highlight)
 *   'H' : slots.hairShadow   (hair underside / deep locks)
 *   'm' : slots.hairMid      (hair base color)
 *   'l' : slots.hairLight    (hair crown / rim highlight)
 *   'C' : slots.outfitShadow (collar crease, fold shadow)
 *   'c' : slots.outfitMid    (main garment fill)
 *   't' : slots.outfitLight  (shoulder rim / lapel highlight)
 *   'A' : slots.accentDark   (trim, strap, scarf shadow, badge base)
 *   'a' : slots.accentBright (glowing visor, scarf highlight, sparks, status LED)
 *   'W' : slots.eyeWhite     (sclera + specular eye gleam)
 *   'E' : slots.eyeIris      (iris tone)
 *   'G' : index 16           (brass / bronze dark)
 *   'g' : index 17           (brass / gold mid)
 *   'y' : index 18           (brass / gold bright highlight)
 *   'M' : index 19           (steel / slate metal mid)
 *   'w' : index 20           (steel / silver bright)
 *   'R' : index 21           (alert crimson)
 *   'P' : index 22           (amber / workshop spark orange)
 *   'T' : index 23           (ivory shirt / crisp collar trim)
 */

export type PixelToken =
  | '.'
  | 'O'
  | 'B'
  | 'b'
  | 'S'
  | 's'
  | 'h'
  | 'H'
  | 'm'
  | 'l'
  | 'C'
  | 'c'
  | 't'
  | 'A'
  | 'a'
  | 'W'
  | 'E'
  | 'G'
  | 'g'
  | 'y'
  | 'M'
  | 'w'
  | 'R'
  | 'P'
  | 'T';

export interface PixelStamp {
  x: number;
  y: number;
  rows: readonly string[];
}

export interface HairTemplate {
  back?: PixelStamp;
  front: PixelStamp;
  /** Optional alternate tip pixels shifted 1px on sway frames */
  swayHint?: PixelStamp;
}

export interface EyeTemplate {
  open: PixelStamp;
  blink: PixelStamp;
  /** Optional glint frame used in 'working' / active states */
  focused?: PixelStamp;
}

/** Resolves a single ASCII token into an index `0..23` inside a PixelPalette, or `-1` for transparent. */
export function tokenToSlotIndex(
  token: string,
  slots: {
    outline: number;
    bgDark: number;
    bgRim: number;
    skinShadow: number;
    skinMid: number;
    skinLight: number;
    hairShadow: number;
    hairMid: number;
    hairLight: number;
    outfitShadow: number;
    outfitMid: number;
    outfitLight: number;
    accentDark: number;
    accentBright: number;
    eyeWhite: number;
    eyeIris: number;
  },
  paletteLength: number,
): number {
  const safeAux = (idx: number, fallback: number) => (idx < paletteLength ? idx : fallback);
  switch (token) {
    case '.':
      return -1;
    case 'O':
      return slots.outline;
    case 'B':
      return slots.bgDark;
    case 'b':
      return slots.bgRim;
    case 'S':
      return slots.skinShadow;
    case 's':
      return slots.skinMid;
    case 'h':
      return slots.skinLight;
    case 'H':
      return slots.hairShadow;
    case 'm':
      return slots.hairMid;
    case 'l':
      return slots.hairLight;
    case 'C':
      return slots.outfitShadow;
    case 'c':
      return slots.outfitMid;
    case 't':
      return slots.outfitLight;
    case 'A':
      return slots.accentDark;
    case 'a':
      return slots.accentBright;
    case 'W':
      return slots.eyeWhite;
    case 'E':
      return slots.eyeIris;
    case 'G':
      return safeAux(16, slots.accentDark);
    case 'g':
      return safeAux(17, slots.accentBright);
    case 'y':
      return safeAux(18, slots.eyeWhite);
    case 'M':
      return safeAux(19, slots.outfitMid);
    case 'w':
      return safeAux(20, slots.outfitLight);
    case 'R':
      return safeAux(21, slots.accentBright);
    case 'P':
      return safeAux(22, slots.accentBright);
    case 'T':
      return safeAux(23, slots.eyeWhite);
    default:
      return -1;
  }
}

/** Stamps a PixelStamp onto a 48x48 token canvas with bounds clipping. */
export function stampOntoGrid(
  grid: string[][],
  stamp: PixelStamp | undefined,
  dx = 0,
  dy = 0,
): void {
  if (!stamp) return;
  for (let r = 0; r < stamp.rows.length; r++) {
    const py = stamp.y + r + dy;
    if (py < 0 || py >= PORTRAIT_NATIVE_SIZE) continue;
    const row = stamp.rows[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch === '.') continue;
      const px = stamp.x + c + dx;
      if (px < 0 || px >= PORTRAIT_NATIVE_SIZE) continue;
      grid[py][px] = ch;
    }
  }
}

/**
 * Generates the subtle framed dark SNES RPG portrait backdrop (48x48).
 * Includes a 1px inner bevel frame, corner rivets, and subtle radial bust halo.
 */
export function buildBackdropRows(): string[] {
  const rows: string[] = [];
  for (let y = 0; y < PORTRAIT_NATIVE_SIZE; y++) {
    let line = '';
    for (let x = 0; x < PORTRAIT_NATIVE_SIZE; x++) {
      if (x === 0 || y === 0 || x === 47 || y === 47) {
        line += 'O';
      } else if (x === 1 || y === 1 || x === 46 || y === 46) {
        // Inner RPG frame bevel with corner accents
        const isCorner =
          (x <= 3 || x >= 44) && (y <= 3 || y >= 44);
        line += isCorner ? 'M' : 'b';
      } else if ((x === 3 || x === 44) && (y === 3 || y === 44)) {
        line += 'b';
      } else {
        // Subtle vertical & radial bust vignette
        const dx = x - 23.5;
        const dy = y - 22;
        const distSq = dx * dx + dy * dy;
        if (distSq < 155 && y > 6 && y < 38) {
          line += 'b';
        } else {
          line += 'B';
        }
      }
    }
    rows.push(line);
  }
  return rows;
}

/**
 * Core head, jaw, ears, nose, mouth, and neck silhouette.
 * Centered at x = 23.5 (`x = 14..33`, `y = 10..32`).
 */
export const HEAD_BASE_STAMP: PixelStamp = {
  x: 14,
  y: 10,
  rows: [
    '....OOOOOOOOOOOO....', // y=10: crown outline
    '..OOssssssssssssOO..', // y=11: upper forehead
    '.OshhhhhhhhhhhhhhsO.', // y=12: forehead highlight
    '.OshhhhhhhhhhhhhhsO.', // y=13
    '.OssssssssssssssssO.', // y=14: upper brow area
    '.OssssssssssssssssO.', // y=15
    '.OssssssssssssssssO.', // y=16: brow ridge
    '.OssssssssssssssssO.', // y=17
    'OOssssssssssssssssOO', // y=18: upper ear / temple
    'OsSssssssssssssssSsO', // y=19: ears + eye band
    'OsSssssshhhssssssSsO', // y=20: ears + nose bridge highlight
    'OSSSSSSSSssssssssSsO', // y=21: lower ear + cheek
    '.OsssssshSssssssSsO.', // y=22: cheek + subtle nose shadow
    '.OssssssSSssssssSsO.', // y=23: nose tip
    '.OsssssssssssssssSO.', // y=24: upper lip
    '..OsssssSOOSsssssO..', // y=25: mouth (subtle determined line)
    '..OSssssssssssssSO..', // y=26: jaw taper
    '...OSSssssssssSSO...', // y=27: chin shadow
    '....OOSSSSSSSSOO....', // y=28: chin outline + neck shadow
    '.....OSSSSSSSSO.....', // y=29: neck shadow
    '.....OssssssssO.....', // y=30: neck mid
    '.....OssssssssO.....', // y=31: neck base
    '......OssssssO......', // y=32: collarbone dip
  ],
};

/**
 * Six expressive 48x48 RPG eye styles (`x = 17, y = 17`, width 14px spanning both eyes).
 * Open eyes feature dark upper lash, sclera ('W'), colored iris ('E'), and specular gleam.
 */
export const EYE_TEMPLATES: Record<EyeStyleId, EyeTemplate> = {
  determined: {
    open: {
      x: 17,
      y: 17,
      rows: [
        '.OOO......OOO.', // brow
        'OOWEO....OEWOO', // upper lash + eye
        '.WWEs....sEWW.', // iris + sclera
        '.SSss....ssSS.', // lower lid shadow
      ],
    },
    blink: {
      x: 17,
      y: 17,
      rows: [
        '..............',
        '.sOOs....sOOs.',
        '.OOOO....OOOO.',
        '.sSSs....sSSs.',
      ],
    },
    focused: {
      x: 17,
      y: 17,
      rows: [
        '.OOO......OOO.',
        'OOWaO....OaWOO',
        '.WWEs....sEWW.',
        '.SSss....ssSS.',
      ],
    },
  },
  calm: {
    open: {
      x: 17,
      y: 17,
      rows: [
        '.OO........OO.',
        'OOWEO....OEWOO',
        '.WEEs....sEEW.',
        '.ssss....ssss.',
      ],
    },
    blink: {
      x: 17,
      y: 17,
      rows: [
        '..............',
        '.ssss....ssss.',
        '.OOOO....OOOO.',
        '.sSSs....sSSs.',
      ],
    },
    focused: {
      x: 17,
      y: 17,
      rows: [
        '.OO........OO.',
        'OOWaO....OaWOO',
        '.WEEs....sEEW.',
        '.SSss....ssSS.',
      ],
    },
  },
  bright: {
    open: {
      x: 17,
      y: 17,
      rows: [
        '.OOO......OOO.',
        'OWWEO....OEWWO',
        'OWEEO....OEEWO',
        '.SSss....ssSS.',
      ],
    },
    blink: {
      x: 17,
      y: 17,
      rows: [
        '..............',
        '.OOOO....OOOO.',
        '.sSSs....sSSs.',
        '.ssss....ssss.',
      ],
    },
    focused: {
      x: 17,
      y: 17,
      rows: [
        '.OOO......OOO.',
        'OWWaO....OaWWO',
        'OWEEO....OEEWO',
        '.SSss....ssSS.',
      ],
    },
  },
  sharp: {
    open: {
      x: 17,
      y: 17,
      rows: [
        'OO..........OO',
        '.OOEO....OEOO.',
        '.WWEs....sEWW.',
        '.SSss....ssSS.',
      ],
    },
    blink: {
      x: 17,
      y: 17,
      rows: [
        '..............',
        'OO..........OO',
        '.OOOO....OOOO.',
        '.ssss....ssss.',
      ],
    },
    focused: {
      x: 17,
      y: 17,
      rows: [
        'OO..........OO',
        '.OOaO....OaOO.',
        '.WWEs....sEWW.',
        '.SSss....ssSS.',
      ],
    },
  },
  'visor-slit': {
    open: {
      x: 17,
      y: 17,
      rows: [
        '.OOO......OOO.',
        'OaaOO....OOaaO',
        '.AAAs....sAAA.',
        '.SSss....ssSS.',
      ],
    },
    blink: {
      x: 17,
      y: 17,
      rows: [
        '.OOO......OOO.',
        'OAAOO....OOAAO',
        '.AAAs....sAAA.',
        '.SSss....ssSS.',
      ],
    },
    focused: {
      x: 17,
      y: 17,
      rows: [
        '.OOO......OOO.',
        'OWaOO....OOaWO',
        '.aaAs....sAaa.',
        '.SSss....ssSS.',
      ],
    },
  },
  'cyber-mono': {
    open: {
      x: 17,
      y: 17,
      rows: [
        'OOOOOOOOOOOOOO',
        'OAMaaWWWWaaMAO',
        'OAAaaEEEEaaAAO',
        '.OOOOOOOOOOOO.',
      ],
    },
    blink: {
      x: 17,
      y: 17,
      rows: [
        'OOOOOOOOOOOOOO',
        'OAMMAAAAAAAMAO',
        'OAAAAAAAAAAAAO',
        '.OOOOOOOOOOOO.',
      ],
    },
    focused: {
      x: 17,
      y: 17,
      rows: [
        'OOOOOOOOOOOOOO',
        'OAaaaWWWWaaaAO',
        'OAAaaPPPPaaAAO',
        '.OOOOOOOOOOOO.',
      ],
    },
  },
};

/**
 * Eight genuinely distinct 16-bit hairstyles (`back` behind head/shoulders + `front` bangs/crown).
 */
export const HAIR_TEMPLATES: Record<HairStyleId, HairTemplate> = {
  spiky: {
    back: {
      x: 12,
      y: 5,
      rows: [
        '.......O....O...........',
        '......OmO..OmO..O.......',
        '....O.OmmOOmmO.OmO......',
        '...OmOOmmmmmmOOmmO......',
        '..OmmOmmmmmmmmmmmOO.....',
        '..OmmmmmmmmmmmmmmmO.....',
        '.OmmmmmmmmmmmmmmmmmO....',
        '.OmHmmmmmmmmmmmmmmHmO...',
        'OmmH..............HmmO..',
        '.OmH..............HmO...',
        '.Omm..............mmO...',
        '..OH..............HO....',
      ],
    },
    front: {
      x: 13,
      y: 8,
      rows: [
        '....OOlmmmmmmllOO.....',
        '...OllmmmmmmmmmmllO...',
        '..OmmmmllmmmmllmmmmO..',
        '..OmmHmlmmllmmmlHmmO..',
        '.OmmH.Omm.Omm.OmmHmmO.',
        '.OmH..Om..Om...Om.HmO.',
        '.OH....O...O....O..HO.',
      ],
    },
    swayHint: {
      x: 12,
      y: 6,
      rows: [
        '......OlO..OlO..........',
      ],
    },
  },

  parted: {
    back: {
      x: 13,
      y: 8,
      rows: [
        '....OOOOOOOOOOOOOO....',
        '..OOmmmmmmmmmmmmmmOO..',
        '.OmmmmmmmmmmmmmmmmmmO.',
        '.OmmH............HmmO.',
        'OmmH..............HmmO',
        'OmH................HmO',
        '.OH................HO.',
      ],
    },
    front: {
      x: 14,
      y: 8,
      rows: [
        '...OOOOOOOOOOOOOO...',
        '.OOllllmmmmmlllllOO.',
        'OllmmmmmmllmmmmmmllO',
        'OmmmmmmmO..OmmmmmmmO',
        'OmmmmmHO....OHmmmmmO',
        'OmmmHO........OHmmmO',
        'OmHO............OHmO',
      ],
    },
  },

  bob: {
    back: {
      x: 11,
      y: 8,
      rows: [
        '.....OOOOOOOOOOOOOOOO.....',
        '...OOmmmmmmmmmmmmmmmmOO...',
        '..OmmmmmmmmmmmmmmmmmmmmO..',
        '.OmmH................HmmO.',
        '.OmH..................HmO.',
        'OmmH..................HmmO',
        'OmmH..................HmmO',
        'OmmH..................HmmO',
        'OmmH..................HmmO',
        'OmmH..................HmmO',
        '.OmH..................HmO.',
        '.OmmH................HmmO.',
        '..OHH................HHO..',
      ],
    },
    front: {
      x: 13,
      y: 8,
      rows: [
        '....OOOOOOOOOOOOOO....',
        '..OOllllllllllllllOO..',
        '.OmmmmmmmmmmmmmmmmmmO.',
        '.OmmllmmmmllmmmmllmmO.',
        '.OmH.Omm.Omm.Omm..HmO.',
        '.OmH..O...O...O...HmO.',
        '.OH................HO.',
      ],
    },
    swayHint: {
      x: 11,
      y: 19,
      rows: [
        '.OmH..................HmO.',
        '..OH..................HO..',
      ],
    },
  },

  cropped: {
    back: {
      x: 14,
      y: 8,
      rows: [
        '...OOOOOOOOOOOOOO...',
        '.OOmmmmmmmmmmmmmmOO.',
        'OmmmmmmmmmmmmmmmmmmO',
        'OmH..............HmO',
      ],
    },
    front: {
      x: 14,
      y: 8,
      rows: [
        '...OOOOOOOOOOOOOO...',
        '.OOllmmmmmmmmmmllOO.',
        'OmmmmllllllllllmmmmO',
        'OmHmmmmmmmmmmmmmmHmO',
        'OH..Omm..Omm..Omm.HO',
      ],
    },
  },

  ponytail: {
    back: {
      x: 13,
      y: 7,
      rows: [
        '.....OOOOOOOOOOOOOO.......',
        '...OOmmmmmmmmmmmmmmOO.....',
        '..OmmmmmmmmmmmmmmmmmmOO...',
        '..OmmH............HmmmmOO.',
        '..OmH..............HmmmmmO',
        '..OH................OHmmmO',
        '....................OmmmmO',
        '....................OmHmmO',
        '...................OmmHmO.',
        '...................OmmHO..',
        '....................OmO...',
        '....................OO....',
      ],
    },
    front: {
      x: 14,
      y: 8,
      rows: [
        '...OOOOOOOOOOOOOO...',
        '.OOllllmmmmmmllllOO.',
        'OmmmmllmmmmmmllmmmmO',
        'OmmmHO.OmmmmmO.OHmmO',
        'OmHO....OmmO....OHmO',
      ],
    },
    swayHint: {
      x: 33,
      y: 14,
      rows: [
        '.OmmHO',
        '..OmO.',
      ],
    },
  },

  mohawk: {
    back: {
      x: 19,
      y: 3,
      rows: [
        '..OOOOOO..',
        '.OllllllO.',
        'OllmmmmllO',
        'OmmmmmmmmO',
        'OmmmHHmmmO',
        'OmmmmmmmmO',
      ],
    },
    front: {
      x: 14,
      y: 9,
      rows: [
        '.....OOllllllOO.....',
        '....OllmmmmmmllO....',
        '.OOO.OmmmmmmmmO.OOO.',
        'OHHOO.OmmHHmmO.OOHHO',
        'OH..O..OmmmmO..O..HO',
        'O.......OmmO.......O',
      ],
    },
  },

  wavy: {
    back: {
      x: 11,
      y: 7,
      rows: [
        '.....OOOOOOOOOOOOOOOO.....',
        '...OOmmmmmmmmmmmmmmmmOO...',
        '..OmmmmmmmmmmmmmmmmmmmmO..',
        '.OmmH................HmmO.',
        '.OmH..................HmO.',
        'OmmH..................HmmO',
        '.OmH..................HmO.',
        'OmmH..................HmmO',
        'OmmH..................HmmO',
        '.OmH..................HmO.',
        'OmmH..................HmmO',
        '.OmmH................HmmO.',
        '..OmmH..............HmmO..',
        '...OHH..............HHO...',
      ],
    },
    front: {
      x: 13,
      y: 8,
      rows: [
        '....OOOOOOOOOOOOOO....',
        '..OOllmmmmmmmmmmllOO..',
        '.OmmmmmmllllllmmmmmmO.',
        '.OmmmmHO......OHmmmmO.',
        '.OmmHO..........OHmmO.',
        '.OmH..............HmO.',
      ],
    },
  },

  'hooded-shaved': {
    back: {
      x: 14,
      y: 9,
      rows: [
        '...OOOOOOOOOOOOOO...',
        '.OOHHHHHHHHHHHHHHOO.',
        'OHmHHHHHHHHHHHHHHmHO',
      ],
    },
    front: {
      x: 14,
      y: 9,
      rows: [
        '...OOOOOOOOOOOOOO...',
        '.OOHmmmmmmmmmmmmHOO.',
        'OHHmmmmmmmmmmmmmmHHO',
        'OH................HO',
      ],
    },
  },
};

/**
 * Seven distinct RPG bust outfits (`y = 28..47`, shoulders spanning `x = 7..40`).
 */
export const OUTFIT_TEMPLATES: Record<OutfitId, PixelStamp> = {
  'mechanic-coveralls': {
    x: 7,
    y: 29,
    rows: [
      '...........O........O.............', // y=29 collar tips
      '..........OtO......OtO............', // y=30
      '........OOtccO....OccTOO..........', // y=31
      '......OOtccccO....OccccTOO........', // y=32
      '....OOttcccccCO..OCcccccctOO......', // y=33 strap + chest
      '...OttccAAccccO..OccccAAccttO.....', // y=34 brass buckle straps
      '..OtcccAggAcccCOOCcccAggAccctO....', // y=35
      '..OccccAAAccccOOOOccccAAAccccO....', // y=36 utility zip & straps
      '.OcccccAAAccccCMMCccccAAAcccccO...', // y=37 steel zipper pull
      '.OcccccAAAccccCMMCccccAAAcccccO...', // y=38
      '.OcccccaaaccccCCCCccccaaacccccO...', // y=39 pocket trim
      '.OcccccCCCccccC..CccccCCCcccccO...', // y=40
      '.OcccccccccccCC..CCcccccccccccO...', // y=41
      '.OccccOCCcccCCC..CCCcccCCOccccO...', // y=42 chest pockets
      '.OccccOaaOccCCC..CCCccOaaOccccO...', // y=43
      '.OccccOCCcccCCC..CCCcccCCOccccO...', // y=44
      '.OCCCCCCCCCCCCO..OCCCCCCCCCCCCO...', // y=45
      '.OCCCCCCCCCCCCO..OCCCCCCCCCCCCO...', // y=46
    ],
  },

  'tactical-coat': {
    x: 7,
    y: 28,
    rows: [
      '..........OO........OO............', // high popped collar
      '.........OttO......OttO...........',
      '........OtccO......OccTO..........',
      '......OOtcccCO....OCccctOO........',
      '....OOttccccCO....OCccccttOO......',
      '...OttccAggacCO..OCcaggaCcctO.....', // rank lapel pins
      '..OtccccAAAacCO..OCcaAAACccctO....',
      '..OcccccCCCCcCO..OCcCCCCcccccO....',
      '.OccccccCtttcCOOOOCctttCccccccO...', // tactical chest harness
      '.OccccccCAAAGCOOOOCGAAACccccccO...',
      '.OccccccCccccCO..OCccccCccccccO...',
      '.OccccccCccccCO..OCccccCccccccO...',
      '.OccccccCaaacCO..OCcaaaCccccccO...',
      '.OccccccCccccCO..OCccccCccccccO...',
      '.OccccccCccccCO..OCccccCccccccO...',
      '.OccccccCccccCO..OCccccCccccccO...',
      '.OCCCCCCCCCCCOO..OOCCCCCCCCCCCO...',
      '.OCCCCCCCCCCCOO..OOCCCCCCCCCCCO...',
    ],
  },

  'lab-coat': {
    x: 7,
    y: 29,
    rows: [
      '..........O..........O............',
      '.........OTO........OTO...........',
      '........OTTO........OTTO..........',
      '......OOTTTcO......OcTTTOO........',
      '....OOTTTTTcCO....OCcTTTTTOO......',
      '...OTTTTTTTcCO....OCcTTTTTTTO.....',
      '..OTTTcccTTTcCO..OCcTTTcccTTTO....',
      '..OTTTcaacTTcCO..OCcTTcaacTTTO....', // ID badge / pocket pen
      '.OTTTTccccTTTcCOOCcTTTccccTTTTO...',
      '.OTTTTTTTTTTTcCCCCcTTTTTTTTTTTO...',
      '.OTTTTTTTTTTTcOOOOcTTTTTTTTTTTO...',
      '.OTTTTTTTTTTTTcMMcTTTTTTTTTTTTO...',
      '.OTTTTccccTTTTcMMcTTTTccccTTTTO...',
      '.OTTTTccccTTTTcCCcTTTTccccTTTTO...',
      '.OTTTTccccTTTTcCCcTTTTccccTTTTO...',
      '.OTTTTTTTTTTTTcCCcTTTTTTTTTTTTO...',
      '.OCCCCCCCCCCCCcCCcCCCCCCCCCCCCO...',
      '.OCCCCCCCCCCCCcCCcCCCCCCCCCCCCO...',
    ],
  },

  'hooded-cloak': {
    x: 7,
    y: 27,
    rows: [
      '.........OOO........OOO...........',
      '........OtccO......OccTO..........',
      '.......OtccccO....OcccctO.........',
      '.....OOtcccccCO..OCcccccctOO......',
      '....OttccccccCO..OCcccccccttO.....',
      '...OtcccccccCCOOOOCCcccccccctO....',
      '..OtccccccCCCAGGGACCCcccccccctO...', // cloak clasp
      '..OccccccCCAAyyyyyyAACCCCCCCccO...',
      '.OccccccCCCAAyyyyyyAACCCCCCcccO...',
      '.OccccccCCCccCCCCCCccCCCCCCcccO...',
      '.OccccccCCCccCCCCCCccCCCCCCcccO...',
      '.OccccccCCcccCCCCCCcccCCCCCcccO...',
      '.OccccccCCcccCCCCCCcccCCCCCcccO...',
      '.OccccccCCcccCCCCCCcccCCCCCcccO...',
      '.OccccccCCcccCCCCCCcccCCCCCcccO...',
      '.OCCCCCCCOCCCcCCCCcCCCOCOOOOCCO...',
      '.OCCCCCCCOCCCCCCCCCCCCOCOOOOCCO...',
      '.OCCCCCCCOCCCCCCCCCCCCOCOOOOCCO...',
    ],
  },

  'field-blazer': {
    x: 7,
    y: 29,
    rows: [
      '..........O..........O............',
      '.........OTO........OTO...........',
      '........OTtcO......OctTO..........',
      '......OOtcccO......OcccTOO........',
      '....OOtcccccCO....OCccccctOO......',
      '...OtccccTTTTCO..OCTTTTcccctO.....', // crisp shirt & tie
      '..OtccccTTAAtCO..OCtAATTcccctO....',
      '..OccccctTAATcCOOCcTAATtcccccO....',
      '.OccccccctAAtCCCCCCtAAtcccccccO...',
      '.OccccccctAAtcCCCCctAAtcccccccO...',
      '.OccccccccttcCOOOOcttccccccccO....',
      '.OcccccccccccCOyyOCcccccccccccO...', // gold button
      '.OcccccccccccCOCCOccccccccccccO...',
      '.OccccaaaccccCOyyOCccccaaaccccO...',
      '.OcccccccccccCOCCOccccccccccccO...',
      '.OcccccccccccCOCCOccccccccccccO...',
      '.OCCCCCCCCCCCOO..OOCCCCCCCCCCCO...',
      '.OCCCCCCCCCCCOO..OOCCCCCCCCCCCO...',
    ],
  },

  'cyber-armor': {
    x: 7,
    y: 28,
    rows: [
      '.........OOO........OOO...........',
      '........OMwMO......OMwMO..........',
      '......OOMcccMO....OMcccMOO........',
      '....OOMwwccccMO..OMccccwwMOO......',
      '...OMwwccccccMOOOOOMccccccwwMO....', // armored pauldrons
      '..OMwccccAAAcMMaaMMcAAAccccwMO....',
      '..OMccccAaaAAMMaaMMAAaaAccccMO....', // glowing chest core
      '.OMccccCAAACCcCMMCcCCAAACccccMO...',
      '.OMcccCCccccCCCMMCCCccccCCcccMO...',
      '.OMcccCccccccCMMMMCccccccCcccMO...',
      '.OMcccCccaaacCMMMMCcaaacCccccMO...',
      '.OMcccCccccccCMMMMCccccccCcccMO...',
      '.OMcccCccccccCMMMMCccccccCcccMO...',
      '.OMcccCccccccCMMMMCccccccCcccMO...',
      '.OMccccCCCCCCCMMMMCCCCCCCccccMO...',
      '.OMCCCCCCCCCCCMMMMCCCCCCCCCCCMO...',
      '.OCCCCCCCCCCCCOOOOCCCCCCCCCCCCO...',
      '.OCCCCCCCCCCCCOOOOCCCCCCCCCCCCO...',
    ],
  },

  'knit-turtleneck': {
    x: 7,
    y: 28,
    rows: [
      '...........OOOOOOOOOO.............',
      '..........OttttttttttO............',
      '..........OccccccccccO............',
      '........OOtccCCCCCCcctOO..........',
      '......OOtccccccccccccccctOO.......',
      '....OOttcccccccccccccccccttOO.....',
      '...OttccccccccccccccccccccctO.....',
      '..OtccCccCccCccCccCccCccCccctO....', // knit rib pattern
      '..OccccccccccccccccccccccccccO....',
      '.OccccCccCccCccCccCccCccCcccccO...',
      '.OccccccccccccccccccccccccccccO...',
      '.OccccCccCccCccCccCccCccCcccccO...',
      '.OccccccccccccccccccccccccccccO...',
      '.OccccCccCccCccCccCccCccCcccccO...',
      '.OccccccccccccccccccccccccccccO...',
      '.OccccCccCccCccCccCccCccCcccccO...',
      '.OCCCCCCCCCCCCCCCCCCCCCCCCCCCCO...',
      '.OCCCCCCCCCCCCCCCCCCCCCCCCCCCCO...',
    ],
  },
};

/**
 * Nine distinct accessories layered cleanly above head/hair/eyes.
 * Brass goggles rest on the forehead/brow so expressive eyes blink cleanly underneath.
 */
export const ACCESSORY_TEMPLATES: Record<AccessoryId, PixelStamp | undefined> = {
  none: undefined,

  'brass-goggles': {
    x: 13,
    y: 12,
    rows: [
      '...OOOOOO....OOOOOO...', // top brass rim
      '.OOGggggGO..OGggggGOO.',
      'OGGgaAAyyGOOGGgaAAyyGO', // amber lens + specular highlight
      'OGGgaAAAaGggGGgaAAAaGO',
      '.OOGGGGGGO..OGGGGGGOO.', // lower rim + temple strap
      '...OOOOOO....OOOOOO...',
    ],
  },

  'headset-mic': {
    x: 12,
    y: 8,
    rows: [
      '......OOOOOOOOOOOO......', // headband
      '....OOMwwwwwwwwwwMOO....',
      '...OM...................',
      '..OM....................',
      '..OM....................',
      '.OM.....................',
      '.OM.....................',
      '.OM.....................',
      'OAM.....................', // left earcup + status LED
      'OaMO....................',
      'OAMO....................',
      'OAMO....................',
      '.OMO....................',
      '..OO....................',
      '...OO...................',
      '....OOO.................',
      '......OOOOO.............', // boom mic toward mouth
      '.........OaO............',
    ],
  },

  'round-glasses': {
    x: 16,
    y: 17,
    rows: [
      '.OOOO......OOOO.',
      'O.W..OOOOOO..W.O', // bridge + corner gleam
      'O....O....O....O',
      '.OOOO......OOOO.',
    ],
  },

  'tactical-visor': {
    x: 14,
    y: 17,
    rows: [
      '..OOOOOOOOOOOOOO..',
      '.OMaaWWaaaaWWaaMO.', // sleek glowing cyan/accent visor
      '.OMaaaaaaaaaaaaMO.',
      '..OAAAAAAAAAAAAO..',
    ],
  },

  beret: {
    x: 13,
    y: 5,
    rows: [
      '......OOOOOOOOO.......',
      '....OOtttttttttOO.....',
      '..OOttcccccccccttOO...',
      '.OttccccccccccccccctO.',
      '.OccccccccccccyyccccO.', // brass crest pin
      '.OccccccccccccggccccO.',
      '..OCCCCCCCCCCCCCCCCO..',
      '...OOOOOOOOOOOOOOOO...',
    ],
  },

  'knit-beanie': {
    x: 14,
    y: 5,
    rows: [
      '.......OOOOOO.......',
      '.....OOaaaaaaOO.....',
      '...OOaaAAAAAAaaOO...',
      '..OaAAaaAAAAaaAAaO..',
      '.OaaAAaaAAAAaaAAaaO.',
      '.OOOOOOOOOOOOOOOOOO.',
      '.OAAaaAAaaAAaaAAaaO.', // ribbed cuff
      '.OCCCCCCCCCCCCCCCCO.',
      '..OOOOOOOOOOOOOOOO..',
    ],
  },

  'antenna-crest': {
    x: 11,
    y: 8,
    rows: [
      '.O........................O.',
      'OaO......................OaO', // glowing antenna tips
      'OMO......................OMO',
      'OMO......................OMO',
      '.OMO....................OMO.',
      '.OAMO..................OAMO.',
      '..OMO..................OMO..',
      '..OAMO................OAMO..',
      '...OO..................OO...',
    ],
  },

  'workshop-scarf': {
    x: 14,
    y: 26,
    rows: [
      '...OOOOOOOOOOOOOO...',
      '..OaaAAAAAAAAAAaaO..',
      '.OaaaaAAAAAAAAaaaaO.',
      '.OAAaaaaAAAAaaaaAAO.',
      '..OAAAaaaaaaaaAAAO..',
      '...OOOOOOaaAAOOOO...',
      '........OaaAAO......',
      '........OaAAAO......',
      '........OAAaAO......',
      '.........OAAO.......',
      '.........OOOO.......',
    ],
  },
};

export interface WorkingHandFrame {
  leftHand: PixelStamp;
  rightHand: PixelStamp;
  keyGlow?: PixelStamp;
}

/**
 * Crisp 16-bit mini pixel keyboard & desk edge (y = 43..46, x = 4..43)
 * with key highlights and soft monitor/screen light reflection ('a', 'w', 'T').
 */
export const WORKING_KEYBOARD_STAMP: PixelStamp = {
  x: 4,
  y: 43,
  rows: [
    '........OOOOOOOOOOOOOOOOOOOOOOOO........',
    '..OOOOOOOMwwMTTMTTMaaMTTMTTMwwMOOOOOOO..',
    '.OMMMMMaOMwwMTTMaTTTTTTaMTTMwwMOaMMMMMO.',
    '.OCCCCCCOMMMMMMMMMMMMMMMMMMMMMMOCCCCCCO.',
  ],
};

/**
 * Four-frame alternating typing hand animation across y = 40..45:
 * frame 0: left hand down / right up
 * frame 1: both tap/mid
 * frame 2: right hand down / left up
 * frame 3: alternate tap
 */
export const WORKING_HAND_FRAMES: readonly [
  WorkingHandFrame,
  WorkingHandFrame,
  WorkingHandFrame,
  WorkingHandFrame,
] = [
  {
    leftHand: {
      x: 13,
      y: 42,
      rows: [
        '.OOOO..',
        'OshhhO.',
        'OsshsSO',
        '.OOOO..',
      ],
    },
    rightHand: {
      x: 28,
      y: 40,
      rows: [
        '..OOOO.',
        '.OhhhsO',
        'OSshssO',
        '.OOcOO.',
      ],
    },
    keyGlow: {
      x: 18,
      y: 44,
      rows: [
        '.W',
        'a.',
      ],
    },
  },
  {
    leftHand: {
      x: 15,
      y: 41,
      rows: [
        '.OOOO..',
        'OshhhO.',
        'OsshsSO',
        '.OOcOO.',
      ],
    },
    rightHand: {
      x: 26,
      y: 41,
      rows: [
        '..OOOO.',
        '.OhhhsO',
        'OSshssO',
        '.OOcOO.',
      ],
    },
    keyGlow: {
      x: 21,
      y: 45,
      rows: [
        'W....a',
      ],
    },
  },
  {
    leftHand: {
      x: 13,
      y: 40,
      rows: [
        '.OOOO..',
        'OshhhO.',
        'OsshsSO',
        '.OOcOO.',
      ],
    },
    rightHand: {
      x: 28,
      y: 42,
      rows: [
        '..OOOO.',
        '.OhhhsO',
        'OSshssO',
        '..OOOO.',
      ],
    },
    keyGlow: {
      x: 28,
      y: 44,
      rows: [
        'W.',
        '.a',
      ],
    },
  },
  {
    leftHand: {
      x: 14,
      y: 41,
      rows: [
        '.OOOO..',
        'OshhhO.',
        'OsshsSO',
        '.OOcOO.',
      ],
    },
    rightHand: {
      x: 29,
      y: 41,
      rows: [
        '..OOOO.',
        '.OhhhsO',
        'OSshssO',
        '.OOcOO.',
      ],
    },
    keyGlow: {
      x: 16,
      y: 45,
      rows: [
        'a.......W',
      ],
    },
  },
];

export function createEmptyTokenGrid(): string[][] {
  return Array.from({ length: PORTRAIT_NATIVE_SIZE }, () =>
    Array.from({ length: PORTRAIT_NATIVE_SIZE }, () => '.'),
  );
}
