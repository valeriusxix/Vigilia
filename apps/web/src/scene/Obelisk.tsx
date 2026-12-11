import { useFrame } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { Vector3, type Mesh } from "three";
import { useStore } from "../state/store";
import { C } from "./palette";

export const OBELISK_POS = new Vector3(-7.5, 0, -5.5);
const HEIGHT = 5.2;

type Mote = { id: string; t: number };

const glyphY = (i: number) => 0.8 + i * 0.34;
/** Distance from the axis to the front face at height y (square section, tapering). */
const faceZ = (y: number) => (0.55 - (0.23 * y) / HEIGHT) * Math.SQRT1_2 + 0.006;

/** The Ledger. A mote of light flies in for each confirmed attestation, and a glyph is cut. */
export function Obelisk() {
  const pulses = useStore((s) => s.attestationPulses);
  const reduced = useStore((s) => s.reducedMotion);
  const [motes, setMotes] = useState<Mote[]>([]);
  const [glyphs, setGlyphs] = useState<string[]>([]);
  const moteRefs = useRef(new Map<string, Mesh>());

  useEffect(() => {
    const last = pulses[pulses.length - 1];
    if (!last) return;
    if (reduced) setGlyphs((g) => [...g.slice(-11), last]);
    else setMotes((m) => [...m, { id: last, t: 0 }]);
  }, [pulses, reduced]);

  const from = new Vector3(0, 1.6, 6);
  const to = new Vector3(OBELISK_POS.x, 2.4, OBELISK_POS.z);

  useFrame((_, dt) => {
    if (motes.length === 0) return;
    let done: string[] = [];
    for (const m of motes) {
      m.t = Math.min(1, m.t + dt / 1.6);
      const e = 1 - Math.pow(1 - m.t, 3);
      const p = from.clone().lerp(to, e);
      p.y += Math.sin(e * Math.PI) * 1.6;
      moteRefs.current.get(m.id)?.position.copy(p);
      if (m.t >= 1) done = [...done, m.id];
    }
    if (done.length) {
      setMotes((ms) => ms.filter((m) => !done.includes(m.id)));
      setGlyphs((g) => [...g, ...done].slice(-12));
    }
  });

  return (
    <>
    <group position={OBELISK_POS}>
      <mesh position={[0, HEIGHT / 2, 0]} rotation={[0, Math.PI / 4, 0]}>
        <cylinderGeometry args={[0.32, 0.55, HEIGHT, 4, 1]} />
        <meshStandardMaterial color={C.night} metalness={0.2} roughness={0.85} />
      </mesh>
      <mesh position={[0, HEIGHT + 0.25, 0]} rotation={[0, Math.PI / 4, 0]}>
        <coneGeometry args={[0.45, 0.5, 4]} />
        <meshStandardMaterial color={C.brass} metalness={0.8} roughness={0.35} />
      </mesh>
      {/* glyphs on the face toward the terrace */}
      {glyphs.map((g, i) => (
        <mesh key={g} position={[0, glyphY(i), faceZ(glyphY(i))]}>
          <planeGeometry args={[0.18, 0.05]} />
          <meshBasicMaterial color={C.gold} toneMapped={false} />
        </mesh>
      ))}
    </group>
      {motes.map((m) => (
        <mesh
          key={m.id}
          ref={(el) => {
            if (el) moteRefs.current.set(m.id, el);
            else moteRefs.current.delete(m.id);
          }}
          position={from}
        >
          <sphereGeometry args={[0.06, 12, 8]} />
          <meshBasicMaterial color={C.gold} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}
