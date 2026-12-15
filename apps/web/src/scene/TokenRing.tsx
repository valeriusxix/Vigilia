import { Html } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { AdditiveBlending, Color, Euler, Matrix4, Object3D, Quaternion, Vector3, type Group, type InstancedMesh } from "three";
import type { StockListItem } from "@vigilia/shared";
import { useStore } from "../state/store";
import { dotFrag, dotVert, orbitGeometry } from "./DotSphere";
import { coreColor, type LanternState } from "./palette";

export const RING_RADIUS = 3.7;
/** The ring's tilt, so it reads as an orbit seen from slightly above. */
export const RING_TILT = new Euler(0.32, 0, -0.14);
const tiltQ = new Quaternion().setFromEuler(RING_TILT);

/** Shared with the camera rig: how far the ring has turned right now. */
export const ringState = { angle: 0 };

export const stateOf = (s: StockListItem): LanternState => (s.feed ? s.feed.status : "NONE");

/** A token's place on the ring, before the ring's own turn. */
function localPosition(i: number, n: number, out = new Vector3()) {
  const a = (i / Math.max(1, n)) * Math.PI * 2;
  return out.set(Math.cos(a) * RING_RADIUS, 0, Math.sin(a) * RING_RADIUS);
}

/** A token's place in the world right now (ring turn and tilt included). */
export function tokenWorldPosition(i: number, n: number): Vector3 {
  const p = localPosition(i, n);
  p.applyAxisAngle(new Vector3(0, 1, 0), ringState.angle);
  return p.applyQuaternion(tiltQ);
}

const haloVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  // Billboard: keep the halo facing the camera.
  vec4 mv = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float s = length(instanceMatrix[0].xyz);
  mv.xy += position.xy * s;
  gl_Position = projectionMatrix * mv;
}`;
const haloFrag = /* glsl */ `
varying vec2 vUv;
uniform vec3 uColor;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float a = pow(max(0.0, 1.0 - d), 2.0) * 0.6;
  gl_FragColor = vec4(uColor, a);
}`;

type Props = { stocks: StockListItem[]; onSelect: (address: string) => void };

export function TokenRing({ stocks, onSelect }: Props) {
  const n = stocks.length;
  const turn = useRef<Group>(null);
  const cores = useRef<InstancedMesh>(null);
  const halos = useRef<InstancedMesh>(null);
  const hits = useRef<InstancedMesh>(null);
  const labels = useRef<(HTMLDivElement | null)[]>([]);
  const reduced = useStore((s) => s.reducedMotion);
  const hovered = useStore((s) => s.hoveredToken);
  const selected = useStore((s) => s.selectedToken);
  const hover = useStore((s) => s.hover);
  const orbit = useMemo(() => orbitGeometry(260, RING_RADIUS), []);
  useEffect(() => () => orbit.dispose(), [orbit]);
  const uniforms = useMemo(() => ({ uTime: { value: 0 }, uPixelRatio: { value: 1 } }), []);
  const haloUniforms = useMemo(() => ({ uColor: { value: new Color("#0052FF") } }), []);
  const dummy = useMemo(() => new Object3D(), []);
  const m4 = useMemo(() => new Matrix4(), []);
  const tmp = useMemo(() => new Vector3(), []);
  const states = useMemo(() => stocks.map(stateOf), [stocks]);

  useEffect(() => {
    if (!cores.current) return;
    states.forEach((st, i) => cores.current!.setColorAt(i, coreColor[st]));
    if (cores.current.instanceColor) cores.current.instanceColor.needsUpdate = true;
  }, [states]);

  useFrame(({ clock, camera, viewport }, dt) => {
    const t = clock.elapsedTime;
    uniforms.uPixelRatio.value = viewport.dpr;
    uniforms.uTime.value = reduced ? 0 : t;
    // The ring turns slowly; it holds still while a token is hovered or open.
    if (!reduced && !selected && !hovered) ringState.angle += dt * 0.08;
    if (turn.current) turn.current.rotation.y = ringState.angle;

    for (let i = 0; i < n; i++) {
      const st = states[i]!;
      const key = stocks[i]!.address;
      const lift = key === hovered || key === selected ? 1.35 : 1;
      localPosition(i, n, dummy.position);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      hits.current?.setMatrixAt(i, dummy.matrix);

      let s = 0.11 * lift;
      if (!reduced && st === "LIVE") s *= 1 + 0.12 * Math.sin(t * 2.4 + i);
      if (st === "PAUSED" || st === "NONE") s *= 0.7;
      m4.compose(dummy.position, dummy.quaternion, tmp.set(s, s, s));
      cores.current?.setMatrixAt(i, m4);
      const h = (st === "LIVE" ? 0.9 : 0.6) * lift;
      m4.compose(dummy.position, dummy.quaternion, tmp.set(h, h, h));
      halos.current?.setMatrixAt(i, m4);

      // Labels behind the sphere fade back so the front of the ring reads first.
      const el = labels.current[i];
      if (el) {
        const w = tokenWorldPosition(i, n);
        const toCam = tmp.copy(camera.position).normalize();
        const facing = w.normalize().dot(toCam);
        el.style.opacity = String(key === hovered || key === selected ? 1 : 0.35 + 0.65 * Math.max(0, Math.min(1, facing * 1.5 + 0.5)));
      }
    }
    if (cores.current) cores.current.instanceMatrix.needsUpdate = true;
    if (halos.current) halos.current.instanceMatrix.needsUpdate = true;
    if (hits.current) hits.current.instanceMatrix.needsUpdate = true;
  });

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.instanceId === undefined ? null : (stocks[e.instanceId]?.address ?? null));

  return (
    <group rotation={RING_TILT}>
      <group ref={turn}>
        <points geometry={orbit} raycast={() => null}>
          <shaderMaterial vertexShader={dotVert} fragmentShader={dotFrag} uniforms={uniforms} transparent depthWrite={false} />
        </points>
        {n > 0 ? (
          <>
            <instancedMesh ref={halos} args={[undefined, undefined, n]} key={`halo-${n}`} raycast={() => null}>
              <planeGeometry args={[1, 1]} />
              <shaderMaterial vertexShader={haloVert} fragmentShader={haloFrag} uniforms={haloUniforms} transparent depthWrite={false} blending={AdditiveBlending} />
            </instancedMesh>
            <instancedMesh ref={cores} args={[undefined, undefined, n]} key={`core-${n}`} raycast={() => null}>
              <sphereGeometry args={[1, 20, 14]} />
              <meshBasicMaterial toneMapped={false} />
            </instancedMesh>
            {/* A larger invisible target so tokens are easy to hover and click. */}
            <instancedMesh
              ref={hits}
              args={[undefined, undefined, n]}
              key={`hit-${n}`}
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
              <sphereGeometry args={[0.38, 10, 8]} />
              <meshBasicMaterial transparent opacity={0} depthWrite={false} />
            </instancedMesh>
            {stocks.map((s, i) => (
              <Html key={s.address} position={localPosition(i, n)} center zIndexRange={[5, 0]} style={{ pointerEvents: "none" }}>
                <div
                  ref={(el) => {
                    labels.current[i] = el;
                  }}
                  className={`token-label is-${states[i]!.toLowerCase()}`}
                >
                  {s.ticker}
                </div>
              </Html>
            ))}
          </>
        ) : null}
      </group>
    </group>
  );
}
