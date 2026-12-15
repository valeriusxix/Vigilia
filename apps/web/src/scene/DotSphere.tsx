import { Billboard } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { AdditiveBlending, BufferAttribute, BufferGeometry, type Group } from "three";
import { useStore } from "../state/store";

export const SPHERE_RADIUS = 2.3;

/** Seeded so the sphere looks the same on every visit. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

export const dotVert = /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
attribute float aTwinkle;
uniform float uTime;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vFade;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // Dots on the far side of the sphere sit dimmer, so it reads as a globe.
  vec3 n = normalize(mat3(modelViewMatrix) * normalize(position));
  vFade = 0.25 + 0.75 * smoothstep(-0.6, 0.6, n.z);
  vColor = aColor * (0.85 + 0.15 * sin(uTime * 1.3 + aTwinkle * 6.2831));
  gl_PointSize = aSize * uPixelRatio * (20.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;

export const dotFrag = /* glsl */ `
varying vec3 vColor;
varying float vFade;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.2, d) * vFade;
  gl_FragColor = vec4(vColor, a);
}`;

const glowVert = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const glowFrag = /* glsl */ `
varying vec2 vUv;
uniform vec3 uColor;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float a = pow(max(0.0, 1.0 - d), 2.4) * 0.55;
  gl_FragColor = vec4(uColor, a);
}`;

/** Points on a sphere (golden-angle spiral), mostly white with a few Base-blue dots. */
function sphereGeometry(count: number) {
  const r = rng(7);
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const tw = new Float32Array(count);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const rad = Math.sqrt(1 - y * y);
    const a = i * golden;
    pos.set([Math.cos(a) * rad * SPHERE_RADIUS, y * SPHERE_RADIUS, Math.sin(a) * rad * SPHERE_RADIUS], i * 3);
    const blue = r() < 0.07;
    col.set(blue ? [0.24, 0.48, 1.0] : [0.92, 0.94, 1.0], i * 3);
    size[i] = blue ? 1.6 : 0.9 + r() * 0.6;
    tw[i] = r();
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("aColor", new BufferAttribute(col, 3));
  g.setAttribute("aSize", new BufferAttribute(size, 1));
  g.setAttribute("aTwinkle", new BufferAttribute(tw, 1));
  return g;
}

/** A tilted ring of small blue dots around the sphere, like an orbit line. */
export function orbitGeometry(count: number, radius: number) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const tw = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    pos.set([Math.cos(a) * radius, 0, Math.sin(a) * radius], i * 3);
    col.set([0.0, 0.32, 1.0], i * 3);
    size[i] = 1.3;
    tw[i] = i / count;
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("aColor", new BufferAttribute(col, 3));
  g.setAttribute("aSize", new BufferAttribute(size, 1));
  g.setAttribute("aTwinkle", new BufferAttribute(tw, 1));
  return g;
}

export function DotSphere() {
  const tier = useStore((s) => s.tier);
  const reduced = useStore((s) => s.reducedMotion);
  const spin = useRef<Group>(null);
  const sphere = useMemo(() => sphereGeometry(tier === "high" ? 1500 : 900), [tier]);
  // A tier change builds a new sphere; free the old one's GPU buffers.
  useEffect(() => () => sphere.dispose(), [sphere]);
  const uniforms = useMemo(() => ({ uTime: { value: 0 }, uPixelRatio: { value: 1 } }), []);
  const glowUniforms = useMemo(() => ({ uColor: { value: [0.0, 0.32, 1.0] } }), []);

  useFrame(({ clock, viewport }, dt) => {
    // The canvas's own pixel ratio (it drops on the low tier), so dot sizes match what is drawn.
    uniforms.uPixelRatio.value = viewport.dpr;
    uniforms.uTime.value = reduced ? 0 : clock.elapsedTime;
    if (spin.current && !reduced) spin.current.rotation.y += dt * 0.06;
  });

  return (
    <group>
      {/* soft Base-blue glow behind the sphere */}
      <Billboard>
        <mesh position={[0, 0, -0.5]} renderOrder={-1} raycast={() => null}>
          <planeGeometry args={[9, 9]} />
          <shaderMaterial vertexShader={glowVert} fragmentShader={glowFrag} uniforms={glowUniforms} transparent depthWrite={false} blending={AdditiveBlending} />
        </mesh>
      </Billboard>
      <group ref={spin} rotation={[0.25, 0, 0.12]}>
        <points geometry={sphere} raycast={() => null}>
          <shaderMaterial vertexShader={dotVert} fragmentShader={dotFrag} uniforms={uniforms} transparent depthWrite={false} />
        </points>
      </group>
    </group>
  );
}
