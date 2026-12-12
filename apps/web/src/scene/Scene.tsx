import { CameraControls, PerformanceMonitor } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { ACESFilmicToneMapping, SRGBColorSpace } from "three";
import { useStore } from "../state/store";
import { DotSphere } from "./DotSphere";
import { C } from "./palette";
import { TokenRing, tokenWorldPosition } from "./TokenRing";

// On wide screens the home view slides left so the sphere sits to the right of the headline.
const homeView = (wide: boolean) => {
  const x = wide ? -2.6 : 0;
  return { pos: [x, wide ? 1.4 : 2.2, wide ? 11.5 : 15] as const, target: [x, wide ? 0 : -1.2, 0] as const };
};
const isWide = () => typeof window !== "undefined" && window.innerWidth >= 1024;

function Rig({ compact }: { compact: boolean }) {
  const ref = useRef<CameraControls>(null);
  const stocks = useStore((s) => s.stocks);
  const selected = useStore((s) => s.selectedToken);
  const reduced = useStore((s) => s.reducedMotion);

  // Fly to the selected lantern; Escape or closing the sheet flies home (AGENT.md 7.3).
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const i = stocks.findIndex((s) => s.address === selected);
    const animate = !reduced;
    if (i < 0) {
      const home = homeView(isWide());
      void c.setLookAt(...home.pos, ...home.target, animate);
      return;
    }
    const p = tokenWorldPosition(i, stocks.length);
    const out = p.clone().normalize();
    void c.setLookAt(p.x + out.x * 3.2, p.y + 1.0, p.z + out.z * 3.2, p.x * 0.6, p.y * 0.6, p.z * 0.6, animate);
  }, [selected, stocks, reduced]);

  return (
    <CameraControls
      ref={ref}
      makeDefault
      smoothTime={0.45}
      minDistance={3}
      maxDistance={18}
      minPolarAngle={0.5}
      maxPolarAngle={Math.PI - 0.5}
      truckSpeed={0}
      enabled={!compact}
    />
  );
}

export default function Scene({ onSelect }: { onSelect: (address: string) => void }) {
  const stocks = useStore((s) => s.stocks);
  const tier = useStore((s) => s.tier);
  const setTier = useStore((s) => s.setTier);
  const setWebgl = useStore((s) => s.setWebgl);
  const compact = typeof window !== "undefined" && window.innerWidth < 640;

  return (
    <Canvas
      aria-hidden="true"
      dpr={[1, tier === "high" ? 1.75 : 1.25]}
      gl={{ antialias: true, powerPreference: "high-performance" }}
      camera={{ position: [...homeView(isWide()).pos], fov: compact ? 55 : 42, near: 0.1, far: 300 }}
      onCreated={({ gl }) => {
        gl.toneMapping = ACESFilmicToneMapping;
        gl.outputColorSpace = SRGBColorSpace;
        gl.domElement.addEventListener("webglcontextlost", (e) => {
          e.preventDefault();
          setWebgl(false);
        });
      }}
    >
      <PerformanceMonitor onDecline={() => setTier("low")} onIncline={() => setTier("high")} />
      <color attach="background" args={[C.ink]} />
      <fog attach="fog" args={[C.ink, 14, 40]} />
      <DotSphere />
      <TokenRing stocks={stocks} onSelect={onSelect} />
      <Rig compact={compact} />
    </Canvas>
  );
}
