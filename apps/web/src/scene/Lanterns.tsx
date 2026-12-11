import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { Color, InstancedBufferAttribute, LatheGeometry, Matrix4, Object3D, Vector2, Vector3, type InstancedMesh, type ShaderMaterial } from "three";
import type { StockListItem } from "@vigilia/shared";
import { useStore } from "../state/store";
import { coreColor, type LanternState } from "./palette";

export const RING_RADIUS = 4.4;
export const LANTERN_Y = 1.5;

export function lanternPosition(i: number, n: number, radius = RING_RADIUS): Vector3 {
  const a = (i / Math.max(1, n)) * Math.PI * 2 + Math.PI / n;
  return new Vector3(Math.cos(a) * radius, LANTERN_Y, Math.sin(a) * radius);
}

export const stateOf = (s: StockListItem): LanternState => (s.feed ? s.feed.status : "NONE");

/** A lantern's glass, turned on a lathe. */
function lanternGeometry() {
  const pts = [
    [0.0, -0.42],
    [0.2, -0.42],
    [0.26, -0.3],
    [0.3, 0.0],
    [0.26, 0.28],
    [0.14, 0.4],
    [0.06, 0.46],
    [0.0, 0.48],
  ].map(([x, y]) => new Vector2(x, y));
  return new LatheGeometry(pts, 24);
}

const glassVert = /* glsl */ `
attribute float aFrost;
attribute vec3 aTint;
varying float vFrost;
varying vec3 vTint;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vLocal;
void main() {
  vFrost = aFrost;
  vTint = aTint;
  vLocal = position;
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vNormal = normalize(mat3(modelMatrix * instanceMatrix) * normal);
  vView = normalize(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const glassFrag = /* glsl */ `
uniform float uNoise;
varying float vFrost;
varying vec3 vTint;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vLocal;
float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float noise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
void main() {
  float fres = pow(1.0 - max(dot(normalize(vNormal), normalize(vView)), 0.0), 2.2);
  float n = uNoise > 0.5 ? noise(vLocal * 18.0) * 0.6 + noise(vLocal * 41.0) * 0.4 : 0.5;
  float frost = smoothstep(1.0 - vFrost, 1.0 - vFrost + 0.25, n * 0.8 + fres * 0.4) * vFrost;
  vec3 glass = vTint * (0.18 + fres * 0.9);
  vec3 frostCol = vec3(0.66, 0.8, 0.95);
  vec3 col = mix(glass, frostCol * (0.55 + 0.45 * fres), frost);
  float alpha = clamp(0.28 + fres * 0.6 + frost * 0.55, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}`;

type Props = { stocks: StockListItem[]; onSelect: (address: string) => void };

export function Lanterns({ stocks, onSelect }: Props) {
  const n = stocks.length;
  const glass = useRef<InstancedMesh>(null);
  const cores = useRef<InstancedMesh>(null);
  const mat = useRef<ShaderMaterial>(null);
  const tier = useStore((s) => s.tier);
  const reduced = useStore((s) => s.reducedMotion);
  const hovered = useStore((s) => s.hoveredToken);
  const selected = useStore((s) => s.selectedToken);
  const hover = useStore((s) => s.hover);
  const geom = useMemo(lanternGeometry, []);
  const frostNow = useRef<Float32Array>(new Float32Array(0));
  const dummy = useMemo(() => new Object3D(), []);
  const m4 = useMemo(() => new Matrix4(), []);

  const targets = useMemo(() => {
    return stocks.map((s) => {
      const st = stateOf(s);
      return { st, frost: st === "FROZEN" ? 1 : 0, tint: coreColor[st] };
    });
  }, [stocks]);

  // Per-instance attributes. Frost eases toward its target (or jumps, with reduced motion).
  useEffect(() => {
    if (!glass.current) return;
    const prev = frostNow.current;
    const next = new Float32Array(n);
    for (let i = 0; i < n; i++) next[i] = reduced ? targets[i]!.frost : (prev[i] ?? targets[i]!.frost);
    frostNow.current = next;
    glass.current.geometry.setAttribute("aFrost", new InstancedBufferAttribute(next, 1));
    const tint = new Float32Array(n * 3);
    targets.forEach((t, i) => tint.set([t.tint.r, t.tint.g, t.tint.b], i * 3));
    glass.current.geometry.setAttribute("aTint", new InstancedBufferAttribute(tint, 3));
    if (cores.current) {
      targets.forEach((t, i) => cores.current!.setColorAt(i, new Color(t.tint)));
      if (cores.current.instanceColor) cores.current.instanceColor.needsUpdate = true;
    }
  }, [n, targets, reduced]);

  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    const frost = frostNow.current;
    const attr = glass.current?.geometry.getAttribute("aFrost") as InstancedBufferAttribute | undefined;
    for (let i = 0; i < n; i++) {
      const target = targets[i]!;
      const p = lanternPosition(i, n);
      const speed = target.st === "LIVE" ? 1 : target.st === "FROZEN" ? 0.25 : 0.5;
      const bob = reduced || target.st === "PAUSED" || target.st === "NONE" ? 0 : Math.sin(t * 0.6 * speed + i * 1.7) * 0.06;
      const key = stocks[i]!.address;
      const lift = key === hovered || key === selected ? 1.08 : 1;
      dummy.position.set(p.x, p.y + bob, p.z);
      dummy.scale.setScalar(lift);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      glass.current?.setMatrixAt(i, dummy.matrix);

      // Core: LIVE flickers softly; STALE pulses slowly (never faster than 2 s); others hold still.
      let s = 0.13;
      if (!reduced && target.st === "LIVE") s *= 1 + 0.06 * Math.sin(t * 3.1 + i) * Math.sin(t * 1.3 + i * 2);
      if (!reduced && target.st === "STALE") s *= 0.9 + 0.12 * (0.5 + 0.5 * Math.sin((t * Math.PI * 2) / 3));
      if (target.st === "FROZEN") s *= 0.7;
      if (target.st === "PAUSED" || target.st === "NONE") s *= 0.45;
      m4.compose(dummy.position, dummy.quaternion, new Vector3(s * lift, s * lift, s * lift));
      cores.current?.setMatrixAt(i, m4);

      const f = frost[i];
      if (!reduced && f !== undefined) frost[i] = f + (target.frost - f) * Math.min(1, dt * 0.5);
    }
    if (attr) {
      attr.array.set(frost);
      attr.needsUpdate = true;
    }
    if (glass.current) glass.current.instanceMatrix.needsUpdate = true;
    if (cores.current) cores.current.instanceMatrix.needsUpdate = true;
  });

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.instanceId === undefined ? null : (stocks[e.instanceId]?.address ?? null));

  if (n === 0) return null;
  return (
    <group>
      <instancedMesh
        ref={glass}
        args={[geom, undefined, n]}
        key={`glass-${n}`}
        onPointerMove={(e) => {
          e.stopPropagation();
          const a = pick(e);
          if (a !== hovered) hover(a);
          document.body.style.cursor = a ? "pointer" : "";
        }}
        onPointerOut={() => {
          hover(null);
          document.body.style.cursor = "";
        }}
        onClick={(e) => {
          e.stopPropagation();
          const a = pick(e);
          if (a) onSelect(a);
        }}
      >
        <shaderMaterial ref={mat} vertexShader={glassVert} fragmentShader={glassFrag} transparent depthWrite={false} uniforms={{ uNoise: { value: tier === "high" ? 1 : 0 } }} />
      </instancedMesh>
      <instancedMesh ref={cores} args={[undefined, undefined, n]} key={`cores-${n}`} raycast={() => null}>
        <sphereGeometry args={[1, 16, 12]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
    </group>
  );
}
