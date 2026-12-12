import { Color } from "three";

// Scene colours mirror tokens.css; three needs them as numbers, so they live here once.
export const C = {
  ink: new Color("#000000"),
  night: new Color("#0A0B0D"),
  blue: new Color("#0052FF"),
  blueBright: new Color("#3C7BFF"),
  bluePale: new Color("#B3CBFF"),
  white: new Color("#FFFFFF"),
  grey: new Color("#5B616E"),
};

export type LanternState = "LIVE" | "FROZEN" | "STALE" | "PAUSED" | "NONE";

export const coreColor: Record<LanternState, Color> = {
  LIVE: C.blueBright,
  FROZEN: C.white,
  STALE: C.bluePale,
  PAUSED: C.grey,
  NONE: C.grey,
};
