<!--
    The space around the globe, at true scale, drawn by a WebGL shader at
    device resolution. Two layers share one camera:
    - `sky`, under the map: the stars and the Milky Way at their real
      orientation, the Sun and the Moon at their real places for the current
      time, and the glow of the atmosphere around the globe. The map canvas is
      transparent around the globe, so this canvas shows there.
    - `globe`, over the map: the atmosphere on the face of the globe, the night
      side and the band between day and night, so the globe belongs to the scene.
-->
<script lang="ts">
    import { onMount } from "svelte";
    import {
        BODY_DISPLAY_SCALE,
        cameraBasis,
        GALACTIC_CENTRE,
        GALACTIC_NORTH,
        MOON_RADIUS,
        moonPosition,
        siderealAngle,
        SUN_ANGULAR_RADIUS,
        sunDirection,
        TAN_HALF_FOV,
        type SpaceView
    } from "@/geo/space-scene";
    import {
        GLOBE_OVERLAY_FRAGMENT_SHADER,
        MILKY_WAY_FRAGMENT_SHADER,
        SPACE_FRAGMENT_SHADER,
        SPACE_VERTEX_SHADER
    } from "./space-shader";

    interface Props {
        /** The camera and the globe, read on every frame. */
        view: () => SpaceView | null;
        /** `sky` goes under the map, `globe` over it. */
        layer?: "sky" | "globe";
        /** The sky layer only: draw the stars and the Milky Way. */
        stars?: boolean;
        /** The sky layer only: draw the Sun and the Moon. */
        bodies?: boolean;
    }

    let { view, layer = "sky", stars = true, bodies = true }: Props = $props();

    let canvas: HTMLCanvasElement;

    /** The Sun and the Moon move slowly: one new place per second is enough. */
    const EPHEMERIS_INTERVAL_MS = 1000;
    /** How dark the night side gets. The data there must stay readable. */
    const NIGHT_SHADE = 0.4;
    /**
     * The strength of the sunlight in the air, for the tone map of the sky.
     * Over the globe it is lower: the air must not hide the data.
     */
    const AIR_LIGHT_SKY = 12;
    const AIR_LIGHT_GLOBE = 5;
    /** The layer over the globe holds only smooth light and shade: half the pixels are enough, at a quarter of the cost. */
    const GLOBE_RESOLUTION = 0.5;
    /** The size of the Milky Way texture: 0.18° per pixel. The Milky Way is soft, so this is enough. */
    const MILKY_WAY_WIDTH = 2048;
    const MILKY_WAY_HEIGHT = 1024;

    function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
        const shader = gl.createShader(type);
        if (!shader) return null;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            console.error(gl.getShaderInfoLog(shader));
            return null;
        }
        return shader;
    }

    function createProgram(gl: WebGLRenderingContext, fragmentSource: string): WebGLProgram | null {
        const vertex = compile(gl, gl.VERTEX_SHADER, SPACE_VERTEX_SHADER);
        const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
        const program = gl.createProgram();
        if (!vertex || !fragment || !program) return null;
        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            console.error(gl.getProgramInfoLog(program));
            return null;
        }
        return program;
    }

    /** One triangle that covers the viewport, for the program in use. */
    function bindScreenTriangle(gl: WebGLRenderingContext, program: WebGLProgram): void {
        const position = gl.getAttribLocation(program, "aPosition");
        gl.enableVertexAttribArray(position);
        gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    }

    /** Draw the Milky Way into an equirectangular texture in the sky frame, one time. */
    function bakeMilkyWay(gl: WebGLRenderingContext): WebGLTexture | null {
        const program = createProgram(gl, MILKY_WAY_FRAGMENT_SHADER);
        const texture = gl.createTexture();
        const framebuffer = gl.createFramebuffer();
        if (!program || !texture || !framebuffer) return null;

        gl.useProgram(program);
        bindScreenTriangle(gl, program);
        gl.uniform2f(gl.getUniformLocation(program, "uSize"), MILKY_WAY_WIDTH, MILKY_WAY_HEIGHT);
        gl.uniform3fv(gl.getUniformLocation(program, "uGalacticNorth"), GALACTIC_NORTH);
        gl.uniform3fv(gl.getUniformLocation(program, "uGalacticCentre"), GALACTIC_CENTRE);

        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            MILKY_WAY_WIDTH,
            MILKY_WAY_HEIGHT,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            null
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        // The longitude wraps around the sky.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.viewport(0, 0, MILKY_WAY_WIDTH, MILKY_WAY_HEIGHT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteProgram(program);
        return texture;
    }

    onMount(() => {
        // Without WebGL the canvas stays empty: the globe still works.
        const overlay = layer === "globe";
        const gl = canvas.getContext("webgl", {
            antialias: false,
            alpha: overlay,
            premultipliedAlpha: true
        });
        if (!gl) return;
        // One triangle that covers the screen.
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

        let program: WebGLProgram | null;
        if (overlay) {
            program = createProgram(gl, GLOBE_OVERLAY_FRAGMENT_SHADER);
            if (!program) return;
            gl.useProgram(program);
            gl.uniform1f(gl.getUniformLocation(program, "uNightShade"), NIGHT_SHADE);
        } else {
            const milkyWay = bakeMilkyWay(gl);
            program = createProgram(gl, SPACE_FRAGMENT_SHADER);
            if (!program || !milkyWay) return;
            gl.useProgram(program);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, milkyWay);
            gl.uniform1i(gl.getUniformLocation(program, "uMilkyWay"), 0);
        }
        bindScreenTriangle(gl, program);

        // A uniform that a layer does not use has no location, and a set on it does nothing.
        const uniform = (name: string) => gl.getUniformLocation(program, name);
        const at = {
            resolution: uniform("uResolution"),
            time: uniform("uTime"),
            pixelRatio: uniform("uPixelRatio"),
            tanHalfFov: uniform("uTanHalfFov"),
            cameraPos: uniform("uCameraPos"),
            forward: uniform("uForward"),
            right: uniform("uRight"),
            up: uniform("uUp"),
            sidereal: uniform("uSidereal"),
            sunDir: uniform("uSunDir"),
            sunRadius: uniform("uSunRadius"),
            moonPos: uniform("uMoonPos"),
            moonRadius: uniform("uMoonRadius"),
            stars: uniform("uStars"),
            bodies: uniform("uBodies"),
            airLight: uniform("uAirLight")
        };

        gl.uniform1f(at.tanHalfFov, TAN_HALF_FOV);
        if (overlay) {
            gl.uniform1f(at.airLight, AIR_LIGHT_GLOBE);
        } else {
            gl.uniform1f(at.airLight, AIR_LIGHT_SKY);
        }
        gl.uniform1f(at.sunRadius, SUN_ANGULAR_RADIUS * BODY_DISPLAY_SCALE);
        gl.uniform1f(at.moonRadius, MOON_RADIUS * BODY_DISPLAY_SCALE);

        const still = window.matchMedia("(prefers-reduced-motion: reduce)");
        let ratio = 1;
        let frame = 0;
        let ephemerisAt = -Infinity;
        let ephemerisTime: number | null | undefined = undefined;

        const resize = () => {
            ratio = window.devicePixelRatio || 1;
            if (overlay) ratio *= GLOBE_RESOLUTION;
            canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
            canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
            gl.viewport(0, 0, canvas.width, canvas.height);
        };

        const draw = (now: number) => {
            frame = requestAnimationFrame(draw);
            const camera = view();
            if (!camera) return;

            // A fixed time changes only on a user edit. The clock moves, so read it each interval.
            const clockDue = camera.time === null && now - ephemerisAt > EPHEMERIS_INTERVAL_MS;
            if (camera.time !== ephemerisTime || clockDue) {
                ephemerisAt = now;
                ephemerisTime = camera.time;
                const time = new Date(camera.time ?? Date.now());
                gl.uniform1f(at.sidereal, siderealAngle(time));
                gl.uniform3fv(at.sunDir, sunDirection(time));
                gl.uniform3fv(at.moonPos, moonPosition(time));
            }

            gl.uniform1f(at.stars, Number(stars));
            gl.uniform1f(at.bodies, Number(bodies));
            const basis = cameraBasis(camera);
            gl.uniform2f(at.resolution, canvas.width, canvas.height);
            gl.uniform1f(at.pixelRatio, ratio);
            let seconds = now / 1000;
            if (still.matches) seconds = 0;
            gl.uniform1f(at.time, seconds);
            gl.uniform3fv(at.cameraPos, basis.position);
            gl.uniform3fv(at.forward, basis.forward);
            gl.uniform3fv(at.right, basis.right);
            gl.uniform3fv(at.up, basis.up);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        };

        const observer = new ResizeObserver(resize);
        observer.observe(canvas);
        resize();
        frame = requestAnimationFrame(draw);

        return () => {
            observer.disconnect();
            cancelAnimationFrame(frame);
            gl.getExtension("WEBGL_lose_context")?.loseContext();
        };
    });
</script>

<canvas bind:this={canvas} class="space-backdrop" aria-hidden="true"></canvas>

<style lang="scss">
    .space-backdrop {
        display: block;
        width: 100%;
        height: 100%;
        pointer-events: none;
    }
</style>
