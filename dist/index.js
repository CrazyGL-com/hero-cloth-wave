import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import * as React from 'react';
import CrazyGLWrapper, { useContent, useHeroAnimationFrame, useHeroReady, } from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Cloth Wave — silky fabric with anisotropic highlights.

   Physics statement
     Cloth surface is a 2D height field z(x, y, t). Wind drives stacked
     travelling waves along the wind direction with cross-axis modulation
     (so the cloth folds in two visible scales). The pointer adds a
     persistent Gaussian dent that decays exponentially over ~1.4s — the
     "finger pushing the silk" feel. Surface normal is the gradient of
     the height field via finite differences.
     Silk has STRONGLY anisotropic specular: the highlight runs as a band
     perpendicular to the fibre direction, not as a radial spot. Modeled
     here with the Kajiya-Kay shading approximation:
        sin(angle between H and tangent T) raised to a high exponent.
     Diffuse sheen at grazing angles gives the velvety silk wing.

   Algorithm
     - waveHeight(p, t)     stacked sin waves along wind dir + cross-axis
     - pressHeight(p)       Gaussian dent under live pointer
     - surfaceHeight        sum of the above
     - normal               cross-product of partial derivatives
     - shading              diffuse + Kajiya-Kay anisotropic + sheen + Fresnel
     - shadow               fake AO from height (valleys are darker)

   References
     - Kajiya & Kay, "Rendering Fur with 3D Textures" (SIGGRAPH 1989) —
       origin of the sin(H·T_perp)^n anisotropic specular form.
     - Disney BRDF cloth term — diffuse sheen at grazing angles.

   Coordinate spaces
     fragCoord — pixel coords [0..res.x] × [0..res.y]
     fragUV    — aspect-corrected centred  [-aspect/2..aspect/2] × [-0.5..0.5]
     u_input   — runtime pointer in 0..1, top-left origin (Y FLIPPED vs fragUV)
     wind dir  — unit vec2 in fragUV space
   ───────────────────────────────────────────────────────────────────────── */
const VERT = `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

uniform vec2  u_resolution;
uniform float u_time;
uniform vec2  u_input;
uniform float u_press;          // smooth 0..1 press intensity
uniform vec3  u_silk;
uniform vec3  u_highlight;
uniform vec3  u_rim;
uniform vec3  u_bgTop;
uniform vec3  u_bgBot;
uniform float u_anisotropy;
uniform float u_fiberAngle;     // radians
uniform float u_sheen;
uniform vec2  u_windDir;        // unit vec
uniform float u_windAmp;
uniform float u_speed;
uniform float u_scale;

float clothHeight(vec2 p) {
	float t = u_time * u_speed;
	vec2 w = u_windDir;
	vec2 cross_ = vec2(-w.y, w.x);
	float k = 4.0 * u_scale;
	float h = 0.0;
	// Big slow folds along the wind direction.
	h += sin(dot(p, w) * k + t * 1.4) * 0.50;
	// Cross folds — secondary motion perpendicular to the wind.
	h += sin(dot(p, cross_) * (k * 0.7) + t * 0.9) * 0.32;
	// Higher-frequency ripples.
	h += sin(dot(p, w + cross_ * 0.2) * (k * 2.6) + t * 2.1) * 0.16;
	h += sin(dot(p, cross_ + w * 0.3) * (k * 4.1) + t * 2.8) * 0.08;
	return h * u_windAmp;
}

float pressHeight(vec2 p) {
	if (u_press <= 0.0) return 0.0;
	float aspect = u_resolution.x / u_resolution.y;
	vec2 c = vec2((u_input.x - 0.5) * aspect, (u_input.y - 0.5));
	float d = length(p - c);
	// Tight inner dent + softer halo; depresses cloth toward the camera.
	float core = exp(-d * d * 80.0);
	float halo = exp(-d * d * 18.0) * 0.35;
	return -(core + halo) * u_press * 0.55;
}

float surfaceHeight(vec2 p) { return clothHeight(p) + pressHeight(p); }

vec3 surfaceNormal(vec2 p) {
	float e = 0.006;
	float hL = surfaceHeight(p - vec2(e, 0.0));
	float hR = surfaceHeight(p + vec2(e, 0.0));
	float hD = surfaceHeight(p - vec2(0.0, e));
	float hU = surfaceHeight(p + vec2(0.0, e));
	vec3 dx = vec3(2.0 * e, hR - hL, 0.0);
	vec3 dz = vec3(0.0, hU - hD, 2.0 * e);
	return normalize(cross(dz, dx));
}

void main() {
	vec2 res = u_resolution;
	vec2 fragUV = (gl_FragCoord.xy - 0.5 * res) / min(res.x, res.y);

	float h = surfaceHeight(fragUV);
	vec3 N = surfaceNormal(fragUV);
	vec3 V = normalize(vec3(fragUV.x * 0.4, 0.6, -1.0));
	vec3 L = normalize(vec3(0.5, 0.85, 0.4));   // key light upper-front-right

	float ndl = max(0.0, dot(N, L));
	float ndv = max(0.0, dot(N, V));

	// Diffuse with a small ambient floor so cloth never goes pitch black.
	vec3 silk = u_silk * (0.30 + 0.70 * ndl);

	// Kajiya-Kay anisotropic specular. T = fibre tangent direction (in 3D
	// here we approximate it as a horizontal vector rotated by fiberAngle).
	vec3 T = normalize(vec3(cos(u_fiberAngle), 0.0, sin(u_fiberAngle)));
	vec3 H = normalize(L + V);
	float TdH = dot(T, H);
	// sin(angle between H and T) = sqrt(1 - (T·H)^2). Raise to a high power
	// so the highlight is a tight perpendicular band — that's the silk look.
	float anis = pow(sqrt(max(0.0, 1.0 - TdH * TdH)), 80.0 / max(0.2, u_anisotropy));
	silk += u_highlight * anis * 1.4;

	// Disney-style diffuse sheen at grazing angles — the velvety glow.
	float sheen = pow(1.0 - ndv, 5.0);
	silk += u_highlight * sheen * 0.18 * u_sheen;

	// Subtle coloured rim Fresnel — gives the cloth a colour-shifting edge.
	float fres = pow(1.0 - ndv, 4.0);
	silk += u_rim * fres * 0.22;

	// Height-driven AO — valleys (negative h) read as darker, peaks bright.
	silk *= 0.78 + 0.22 * (h + 0.6);

	// Background gradient bleed through at the very corners (vignette).
	vec3 bg = mix(u_bgTop, u_bgBot, 0.5 - fragUV.y);
	float r = length(fragUV);
	float vignette = smoothstep(0.55, 1.5, r);
	silk = mix(silk, bg, vignette * 0.45);

	outColor = vec4(clamp(silk, 0.0, 1.0), 1.0);
}`;
function parseHex(hex) {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(full, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const err = gl.getShaderInfoLog(s);
        console.error('[cloth-wave] compile failed:', err);
        gl.deleteShader(s);
        throw new Error(err || 'compile failed');
    }
    return s;
}
function ClothWaveHero(props) {
    const { size, input, reducedMotion, silkColor = '#5b1235', highlightColor = '#ffd29c', rimColor = '#ff8ac1', bgTopColor = '#0a0613', bgBottomColor = '#1c0820', anisotropy = 1, fiberAngle = 20, sheen = 0.6, windAngle = 12, windAmplitude = 0.5, windSpeed = 1, scale = 1, } = props;
    const content = useContent(props);
    useHeroReady(props);
    const canvasRef = React.useRef(null);
    const glRef = React.useRef(null);
    const programRef = React.useRef(null);
    const uRef = React.useRef({});
    // Smoothly fades the live pointer-press in / out so dents don't pop.
    const pressRef = React.useRef(0);
    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
        if (!gl)
            return;
        glRef.current = gl;
        try {
            const program = gl.createProgram();
            gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
            gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                console.error('[cloth-wave] link failed:', gl.getProgramInfoLog(program));
                throw new Error('link');
            }
            programRef.current = program;
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
            const loc = gl.getAttribLocation(program, 'a_position');
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
            for (const name of [
                'u_resolution', 'u_time', 'u_input', 'u_press',
                'u_silk', 'u_highlight', 'u_rim', 'u_bgTop', 'u_bgBot',
                'u_anisotropy', 'u_fiberAngle', 'u_sheen',
                'u_windDir', 'u_windAmp', 'u_speed', 'u_scale',
            ]) {
                uRef.current[name] = gl.getUniformLocation(program, name);
            }
            gl.useProgram(program);
        }
        catch {
            /* fall through */
        }
    }, []);
    React.useEffect(() => {
        const canvas = canvasRef.current;
        const gl = glRef.current;
        if (!canvas || !gl)
            return;
        const dpr = Math.min(size.dpr, 2);
        const w = Math.max(1, Math.floor(size.width * dpr));
        const h = Math.max(1, Math.floor(size.height * dpr));
        if (canvas.width !== w)
            canvas.width = w;
        if (canvas.height !== h)
            canvas.height = h;
        gl.viewport(0, 0, w, h);
    }, [size.width, size.height, size.dpr]);
    const effSpeed = reducedMotion ? 0 : windSpeed;
    useHeroAnimationFrame(props.rootRef, ({ elapsed, delta }) => {
        // Smoothly track the live press intensity (in 0..1). Faster fade-in
        // (~140ms) than fade-out (~600ms) so dents linger naturally.
        const target = input.active && !reducedMotion ? 1 : 0;
        const tau = target > pressRef.current ? 0.14 : 0.6;
        const k = 1 - Math.exp(-Math.max(0.001, delta) / tau);
        pressRef.current += (target - pressRef.current) * k;
        const gl = glRef.current;
        const program = programRef.current;
        const canvas = canvasRef.current;
        if (!gl || !program || !canvas)
            return;
        const u = uRef.current;
        const [sR, sG, sB] = parseHex(silkColor);
        const [hR, hG, hB] = parseHex(highlightColor);
        const [rR, rG, rB] = parseHex(rimColor);
        const [tR, tG, tB] = parseHex(bgTopColor);
        const [bR, bG, bBl] = parseHex(bgBottomColor);
        const wRad = (windAngle * Math.PI) / 180;
        const fRad = (fiberAngle * Math.PI) / 180;
        gl.uniform2f(u.u_resolution, canvas.width, canvas.height);
        gl.uniform1f(u.u_time, elapsed);
        gl.uniform2f(u.u_input, input.x, 1 - input.y);
        gl.uniform1f(u.u_press, pressRef.current);
        gl.uniform3f(u.u_silk, sR, sG, sB);
        gl.uniform3f(u.u_highlight, hR, hG, hB);
        gl.uniform3f(u.u_rim, rR, rG, rB);
        gl.uniform3f(u.u_bgTop, tR, tG, tB);
        gl.uniform3f(u.u_bgBot, bR, bG, bBl);
        gl.uniform1f(u.u_anisotropy, anisotropy);
        gl.uniform1f(u.u_fiberAngle, fRad);
        gl.uniform1f(u.u_sheen, sheen);
        gl.uniform2f(u.u_windDir, Math.cos(wRad), Math.sin(wRad));
        gl.uniform1f(u.u_windAmp, windAmplitude);
        gl.uniform1f(u.u_speed, effSpeed);
        gl.uniform1f(u.u_scale, scale);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    return (_jsxs(_Fragment, { children: [_jsx("crazygl-stage", { style: { background: bgBottomColor }, children: _jsx("canvas", { ref: canvasRef, className: "crazygl-cloth-canvas", "aria-hidden": "true" }) }), _jsx("crazygl-content", { children: content.node })] }));
}
export default function ClothWave(props) {
    return _jsx(CrazyGLWrapper, { hero: ClothWaveHero, metadata: metadata, ...props });
}
export { metadata };
