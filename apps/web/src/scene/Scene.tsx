import { CameraControls, PerformanceMonitor } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { ACESFilmicToneMapping, SRGBColorSpace } from "three";
import { useStore } from "../state/store";
import { Armillary } from "./Armillary";
import { Lanterns, lanternPosition } from "./Lanterns";
import { Obelisk } from "./Obelisk";
import { C } from "./palette";
import { Sky } from "./Sky";

// On wide screens the home view slides left so the ring sits to the right of the headline.
const homeView = (wide: boolean) => {
  // -2.4 at z 11 pushed the front-right lanterns off the edge; a smaller shift from further back keeps the whole ring in frame.
  const x = wide ? -1.5 : 0;
  return { pos: [x, wide ? 3.6 : 3.4, wide ? 12.5 : 11] as const, target: [x, 1.4, 0] as const };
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
    const p = lanternPosition(i, stocks.length);
    const out = p.clone().setY(0).normalize();
    void c.setLookAt(p.x + out.x * 2.6, p.y + 0.7, p.z + out.z * 2.6, p.x, p.y, p.z, animate);
  }, [selected, stocks, reduced]);

  return (
    <CameraControls
      ref={ref}
      makeDefault
      smoothTime={0.45}
      minDistance={3}
      maxDistance={16}
      minPolarAngle={0.35}
      maxPolarAngle={Math.PI / 2 - 0.06}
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
  const [now, setNow] = useState(() => new Date());
  const compact = typeof window !== "undefined" && window.innerWidth < 640;

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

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
      <fog attach="fog" args={[C.ink, 18, 60]} />
      <ambientLight intensity={0.25} />
      <directionalLight position={[-6, 10, 4]} intensity={0.5} color={C.frost} />
      <pointLight position={[0, 2.2, 0]} intensity={6} distance={12} color={C.gold} />

      <Sky />
      {/* terrace */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <circleGeometry args={[14, 96]} />
        <meshStandardMaterial color={C.night} metalness={0.1} roughness={0.95} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 0]}>
        <ringGeometry args={[6.2, 6.24, 128]} />
        <meshBasicMaterial color={C.brass} transparent opacity={0.5} />
      </mesh>

      <Armillary now={now} />
      <Lanterns stocks={stocks} onSelect={onSelect} />
      <Obelisk />
      <Rig compact={compact} />
    </Canvas>
  );
}
