import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, type Group } from "three";
import { useStore } from "../state/store";

/** Seeded so the sky is the same on every visit. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

const auroraVert = /* glsl */ `
varying vec3 vPos;
void main() {
  vPos = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const auroraFrag = /* glsl */ `
uniform float uTime;
varying vec3 vPos;
void main() {
  // A faint band low over the horizon, slowly drifting. Kept dim: light comes from the lanterns.
  float band = exp(-pow((vPos.y - 0.18 - 0.04 * sin(vPos.x * 3.0 + uTime * 0.05)) * 9.0, 2.0));
  float ripple = 0.6 + 0.4 * sin(vPos.x * 7.0 + vPos.z * 5.0 + uTime * 0.08);
  vec3 col = mix(vec3(0.05, 0.10, 0.16), vec3(0.18, 0.32, 0.36), ripple);
  float horizon = smoothstep(-0.05, 0.4, vPos.y);
  vec3 base = mix(vec3(0.027, 0.035, 0.06), vec3(0.055, 0.078, 0.14), 1.0 - horizon);
  gl_FragColor = vec4(base + col * band * 0.35, 1.0);
}`;

export function Sky() {
  const tier = useStore((s) => s.tier);
  const reduced = useStore((s) => s.reducedMotion);
  const group = useRef<Group>(null);
  const uniforms = useMemo(() => ({ uTime: { value: 0 } }), []);

  const stars = useMemo(() => {
    const n = tier === "high" ? 4000 : 2000;
    const r = rng(7);
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = r() * 2 - 1;
      const th = r() * Math.PI * 2;
      const y = Math.abs(u) * 0.95 + 0.05; // upper hemisphere and a little below
      const s = Math.sqrt(1 - y * y);
      pos.set([Math.cos(th) * s * 80, y * 80 - 6, Math.sin(th) * s * 80], i * 3);
      size[i] = r();
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(pos, 3));
    g.setAttribute("aSize", new BufferAttribute(size, 1));
    return g;
  }, [tier]);

  useFrame((_, dt) => {
    if (reduced) return;
    uniforms.uTime.value += dt;
    if (group.current) group.current.rotation.y += dt * 0.004;
  });

  return (
    <group ref={group}>
      <mesh>
        <sphereGeometry args={[90, 48, 24]} />
        <shaderMaterial side={BackSide} vertexShader={auroraVert} fragmentShader={auroraFrag} uniforms={uniforms} depthWrite={false} />
      </mesh>
      <points geometry={stars}>
        <pointsMaterial size={0.22} sizeAttenuation color="#E9E3D5" transparent opacity={0.75} blending={AdditiveBlending} depthWrite={false} />
      </points>
    </group>
  );
}
