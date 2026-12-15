import { CameraControls, PerformanceMonitor } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { ACESFilmicToneMapping, SRGBColorSpace, type PerspectiveCamera } from "three";
import { useStore } from "../state/store";
import { DotSphere } from "./DotSphere";
import { C } from "./palette";
import { TokenRing, tokenWorldPosition } from "./TokenRing";

// On wide screens the home view slides left so the sphere sits to the right of the headline.
const homeView = (wide: boolean) => {
  const x = wide ? -2.6 : 0;
  return { pos: [x, wide ? 1.4 : 2.2, wide ? 11.5 : 15] as const, target: [x, 0, 0] as const };
};
const widthNow = () => (typeof window === "undefined" ? 1280 : window.innerWidth);

/** The window width, kept current on resize and rotation. */
function useWidth(): number {
  const [w, setW] = useState(widthNow);
  useEffect(() => {
    const on = () => setW(widthNow());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

function Rig({ compact, wide }: { compact: boolean; wide: boolean }) {
  const ref = useRef<CameraControls>(null);
  const selected = useStore((s) => s.selectedToken);
  const reduced = useStore((s) => s.reducedMotion);
  // Only what decides where the camera goes: a price tick must not pull the camera back
  // while someone is orbiting by hand.
  const index = useStore((s) => s.stocks.findIndex((x) => x.address === selected));
  const count = useStore((s) => s.stocks.length);

  // Fly to the selected lantern; Escape or closing the sheet flies home (AGENT.md 7.3).
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const animate = !reduced;
    if (index < 0) {
      const home = homeView(wide);
      void c.setLookAt(...home.pos, ...home.target, animate);
      return;
    }
    const p = tokenWorldPosition(index, count);
    const out = p.clone().normalize();
    void c.setLookAt(p.x + out.x * 3.2, p.y + 1.0, p.z + out.z * 3.2, p.x * 0.6, p.y * 0.6, p.z * 0.6, animate);
  }, [index, count, wide, reduced]);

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

/** The Canvas reads `camera` once; this keeps the field of view right after a resize. */
function Fov({ fov }: { fov: number }) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  useEffect(() => {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }, [camera, fov]);
  return null;
}

export default function Scene({ onSelect }: { onSelect: (address: string) => void }) {
  const stocks = useStore((s) => s.stocks);
  const tier = useStore((s) => s.tier);
  const setTier = useStore((s) => s.setTier);
  const setWebgl = useStore((s) => s.setWebgl);
  const width = useWidth();
  const compact = width < 640;
  const wide = width >= 1024;

  return (
    <Canvas
      aria-hidden="true"
      dpr={[1, tier === "high" ? 1.75 : 1.25]}
      gl={{ antialias: true, powerPreference: "high-performance" }}
      camera={{ position: [...homeView(wide).pos], fov: compact ? 55 : 42, near: 0.1, far: 300 }}
      onCreated={({ gl }) => {
        gl.toneMapping = ACESFilmicToneMapping;
        gl.outputColorSpace = SRGBColorSpace;
        gl.domElement.addEventListener("webglcontextlost", (e) => {
          e.preventDefault();
          setWebgl(false);
        });
      }}
    >
      {/* After a few swings it settles on the low tier instead of rebuilding the sphere forever. */}
      <PerformanceMonitor flipflops={3} onDecline={() => setTier("low")} onIncline={() => setTier("high")} onFallback={() => setTier("low")} />
      <color attach="background" args={[C.ink]} />
      <fog attach="fog" args={[C.ink, 14, 40]} />
      <DotSphere />
      <TokenRing stocks={stocks} onSelect={onSelect} />
      <Fov fov={compact ? 55 : 42} />
      <Rig compact={compact} wide={wide} />
    </Canvas>
  );
}
