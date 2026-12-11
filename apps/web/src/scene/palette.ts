import { Color } from "three";

// Scene colours mirror tokens.css; three needs them as numbers, so they live here once.
export const C = {
  ink: new Color("#07090F"),
  night: new Color("#0E1424"),
  brass: new Color("#B08D57"),
  gold: new Color("#E8B04B"),
  frost: new Color("#A9CCF2"),
  ember: new Color("#E5574A"),
  grey: new Color("#6F6B63"),
  parchment: new Color("#E9E3D5"),
};

export type LanternState = "LIVE" | "FROZEN" | "STALE" | "PAUSED" | "NONE";

export const coreColor: Record<LanternState, Color> = {
  LIVE: C.gold,
  FROZEN: C.frost,
  STALE: C.ember,
  PAUSED: C.grey,
  NONE: C.grey,
};
