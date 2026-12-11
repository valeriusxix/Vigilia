import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import type { Group } from "three";
import { marketClock, openWindows } from "../lib/market";
import { useStore } from "../state/store";
import { C } from "./palette";

const R = 1.9;

/**
 * Nested brass rings. The flat week ring is the one piece of data art that must be exact:
 * its lit arcs are the open feed sessions from market-calendar.json, and the pointer is now.
 */
export function Armillary({ now }: { now: Date }) {
  const reduced = useStore((s) => s.reducedMotion);
  const spin = useRef<Group>(null);
  const windows = useMemo(() => openWindows(now), [Math.floor(now.getTime() / 3_600_000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const { weekFraction } = marketClock(now);

  useFrame((_, dt) => {
    if (!reduced && spin.current) spin.current.rotation.y += dt * 0.05;
  });

  // Week runs clockwise seen from above, Sunday 00:00 ET at the back (-z).
  const angleOf = (f: number) => -Math.PI / 2 - f * Math.PI * 2;

  return (
    <group position={[0, 1.6, 0]}>
      <group ref={spin}>
        <mesh rotation={[0, 0, 0.41]}>
          <torusGeometry args={[R * 1.08, 0.022, 12, 160]} />
          <meshStandardMaterial color={C.brass} metalness={0.85} roughness={0.35} />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0.3, 0]}>
          <torusGeometry args={[R * 0.92, 0.018, 12, 160]} />
          <meshStandardMaterial color={C.brass} metalness={0.85} roughness={0.4} />
        </mesh>
        <mesh rotation={[0, Math.PI / 2, 0]}>
          <torusGeometry args={[R * 0.8, 0.016, 12, 140]} />
          <meshStandardMaterial color={C.brass} metalness={0.85} roughness={0.4} />
        </mesh>
      </group>

      {/* The trading week, flat. Dark track for closed time, lit arcs for open sessions. */}
      <group rotation={[-Math.PI / 2, 0, 0]}>
        <mesh>
          <torusGeometry args={[R * 1.32, 0.02, 8, 200]} />
          <meshStandardMaterial color={C.night} metalness={0.4} roughness={0.8} />
        </mesh>
        {windows.map(([a, b]) => (
          <mesh key={`${a}-${b}`} rotation={[0, 0, angleOf(b) + Math.PI]}>
            <torusGeometry args={[R * 1.32, 0.03, 8, 64, (b - a) * Math.PI * 2]} />
            <meshStandardMaterial color={C.gold} emissive={C.gold} emissiveIntensity={0.5} metalness={0.3} roughness={0.5} />
          </mesh>
        ))}
        {/* now */}
        <group rotation={[0, 0, angleOf(weekFraction) + Math.PI]}>
          <mesh position={[R * 1.32, 0, 0.06]}>
            <sphereGeometry args={[0.07, 16, 12]} />
            <meshBasicMaterial color={C.parchment} />
          </mesh>
        </group>
      </group>

      <mesh>
        <sphereGeometry args={[0.16, 24, 16]} />
        <meshStandardMaterial color={C.brass} metalness={0.9} roughness={0.3} />
      </mesh>
    </group>
  );
}
