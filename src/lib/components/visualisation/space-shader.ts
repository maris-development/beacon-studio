/**
 * The WebGL shaders of the space backdrop. One full-screen triangle; the
 * fragment shader draws the whole scene at device resolution, at true scale,
 * in the Earth-fixed frame of `geo/space-scene.ts`. It works in linear light,
 * tone-maps, and dithers, so the gradients do not band.
 */

export const SPACE_VERTEX_SHADER = `
attribute vec2 aPosition;
void main() {
    gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

/** The noise functions, shared by both fragment shaders. */
const NOISE = `
float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}

vec3 hash33(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
}

float noise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x),
            mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
        mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x),
            mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y),
        f.z);
}

float fbm(vec3 p) {
    float sum = 0.0;
    float amplitude = 0.5;
    for (int octave = 0; octave < 5; octave++) {
        sum += amplitude * noise(p);
        p = p * 2.03 + vec3(1.7, 9.2, 3.1);
        amplitude *= 0.5;
    }
    return sum;
}

`;

/**
 * Single scattering of sunlight in the air (Rayleigh and Mie), after Bruneton
 * and Neyret (2008) and O'Neil (GPU Gems 2, chapter 16). Units are Earth
 * radii: the Earth is a sphere of radius 1 at the origin. It needs the
 * uniform uSunDir. More steps cost more time: the layer over the globe runs it
 * for every pixel of the globe, so it takes fewer.
 */
function scatteringCode(viewSteps: number, lightSteps: number): string {
    return `
// The air is drawn THICKNESS times as thick as it is, with the scattering per length divided by the
// same factor. The air along each ray stays the same, so the colours stay true, but the shell shows
// at a far zoom, where the true shell is one pixel.
const float THICKNESS = 3.0;
// The top of the air: 100 km.
const float ATMOSPHERE_TOP = 1.0 + 0.0157 * THICKNESS;
// Scale heights: 8 km for the molecules, 1.2 km for the haze.
const float RAYLEIGH_HEIGHT = 0.001256 * THICKNESS;
const float MIE_HEIGHT = 0.000188 * THICKNESS;
// Scattering at sea level per Earth radius: 5.8, 13.5 and 33.1 per 1,000 km, and 21 for the haze.
const vec3 RAYLEIGH = vec3(37.0, 86.0, 211.0) / THICKNESS;
const float MIE = 133.8 / THICKNESS;
const float MIE_G = 0.76;
const int VIEW_STEPS = ${viewSteps};
const int LIGHT_STEPS = ${lightSteps};
const float PI_SCATTER = 3.14159265;

// The distances to the two hits of a ray and a sphere at the origin. No hit gives x > y.
vec2 sphereHits(vec3 origin, vec3 dir, float radius) {
    float b = dot(origin, dir);
    float c = dot(origin, origin) - radius * radius;
    float d = b * b - c;
    if (d < 0.0) return vec2(1e9, -1e9);
    float root = sqrt(d);
    return vec2(-b - root, -b + root);
}

// The sunlight that the air scatters toward the camera along one ray, before the ray hits the ground.
vec3 scattering(vec3 origin, vec3 dir) {
    vec2 shell = sphereHits(origin, dir, ATMOSPHERE_TOP);
    if (shell.x > shell.y || shell.y < 0.0) return vec3(0.0);
    float start = max(shell.x, 0.0);
    float end = shell.y;
    vec2 ground = sphereHits(origin, dir, 1.0);
    if (ground.x < ground.y && ground.x > 0.0) end = min(end, ground.x);
    float stepLength = (end - start) / float(VIEW_STEPS);

    vec3 rayleighSum = vec3(0.0);
    vec3 mieSum = vec3(0.0);
    float viewRayleigh = 0.0;
    float viewMie = 0.0;

    for (int i = 0; i < VIEW_STEPS; i++) {
        vec3 point = origin + dir * (start + stepLength * (float(i) + 0.5));
        float height = length(point) - 1.0;
        float rayleighDensity = exp(-height / RAYLEIGH_HEIGHT) * stepLength;
        float mieDensity = exp(-height / MIE_HEIGHT) * stepLength;
        viewRayleigh += rayleighDensity;
        viewMie += mieDensity;

        // A point in the shadow of the Earth gets no sunlight.
        vec2 sunGround = sphereHits(point, uSunDir, 1.0);
        if (sunGround.x < sunGround.y && sunGround.x > 0.0) continue;

        float lightLength = sphereHits(point, uSunDir, ATMOSPHERE_TOP).y / float(LIGHT_STEPS);
        float lightRayleigh = 0.0;
        float lightMie = 0.0;
        for (int j = 0; j < LIGHT_STEPS; j++) {
            vec3 lightPoint = point + uSunDir * lightLength * (float(j) + 0.5);
            float sampleHeight = length(lightPoint) - 1.0;
            lightRayleigh += exp(-sampleHeight / RAYLEIGH_HEIGHT) * lightLength;
            lightMie += exp(-sampleHeight / MIE_HEIGHT) * lightLength;
        }

        vec3 attenuation = exp(-(RAYLEIGH * (viewRayleigh + lightRayleigh) + MIE * 1.1 * (viewMie + lightMie)));
        rayleighSum += rayleighDensity * attenuation;
        mieSum += mieDensity * attenuation;
    }

    float mu = dot(dir, uSunDir);
    float rayleighPhase = 3.0 / (16.0 * PI_SCATTER) * (1.0 + mu * mu);
    float gg = MIE_G * MIE_G;
    float miePhase = 3.0 / (8.0 * PI_SCATTER) * ((1.0 - gg) * (1.0 + mu * mu))
        / ((2.0 + gg) * pow(1.0 + gg - 2.0 * MIE_G * mu, 1.5));
    return rayleighSum * RAYLEIGH * rayleighPhase + mieSum * MIE * miePhase;
}
`;
}

/** The scale of the Milky Way in the baked texture: it holds sqrt(colour × scale), for precision in 8 bits. */
const MILKY_WAY_SCALE = "12.0";

/**
 * Bakes the Milky Way into an equirectangular texture, in the sky frame. It
 * is soft and fixed in the sky, so one bake at the start is enough. The alpha
 * holds the band, for the density of the faint stars.
 */
export const MILKY_WAY_FRAGMENT_SHADER = `
precision highp float;

uniform vec2 uSize;         // pixels of the texture
uniform vec3 uGalacticNorth;
uniform vec3 uGalacticCentre;
${NOISE}
vec3 milkyWay(vec3 dir, out float band) {
    float latitude = dot(dir, uGalacticNorth);
    band = exp(-latitude * latitude / (2.0 * 0.14 * 0.14));
    float toCore = acos(clamp(dot(dir, uGalacticCentre), -1.0, 1.0));
    float bulge = exp(-toCore * toCore / (2.0 * 0.45 * 0.45)) * exp(-latitude * latitude / (2.0 * 0.22 * 0.22));
    // Far from the band the noise adds nothing: skip it, as it is the cost of the shader.
    if (band < 0.004 && bulge < 0.004) return vec3(0.0);

    float clouds = fbm(dir * 3.5);
    float detail = fbm(dir * 11.0 + 4.0);
    // The dark rift: dust along the middle of the band.
    float dust = smoothstep(0.42, 0.72, fbm(dir * 6.0 + 9.0)) * exp(-latitude * latitude / (2.0 * 0.06 * 0.06));

    float glow = band * (0.25 + 0.75 * clouds * clouds) * (0.6 + 0.4 * detail) + bulge * 0.6 * clouds;
    glow *= 1.0 - 0.8 * dust;

    vec3 coolTint = vec3(0.55, 0.62, 0.82);
    vec3 warmTint = vec3(1.0, 0.82, 0.62);
    vec3 color = mix(coolTint, warmTint, clamp(bulge * 1.5, 0.0, 1.0)) * glow * 0.011;

    // Faint emission clouds near the band.
    float red = smoothstep(0.62, 0.85, fbm(dir * 5.0 + 21.0)) * band;
    float teal = smoothstep(0.65, 0.88, fbm(dir * 4.0 + 37.0)) * band;
    color += vec3(0.9, 0.25, 0.35) * red * 0.0025 + vec3(0.2, 0.55, 0.7) * teal * 0.0015;
    return color;
}

const float PI = 3.14159265;

void main() {
    vec2 st = gl_FragCoord.xy / uSize;
    float longitude = (st.x * 2.0 - 1.0) * PI;
    float latitude = (st.y - 0.5) * PI;
    vec3 dir = vec3(cos(latitude) * cos(longitude), cos(latitude) * sin(longitude), sin(latitude));
    float band;
    vec3 color = milkyWay(dir, band);
    gl_FragColor = vec4(sqrt(clamp(color * ${MILKY_WAY_SCALE}, 0.0, 1.0)), band);
}
`;

export const SPACE_FRAGMENT_SHADER = `
precision highp float;

uniform vec2 uResolution;   // device pixels
uniform float uTime;        // seconds, for the shimmer of the Sun
uniform float uPixelRatio;
uniform float uTanHalfFov;
// The camera in the Earth-fixed frame, in Earth radii.
uniform vec3 uCameraPos;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uSidereal;    // radians: the sky frame to the Earth-fixed frame
uniform vec3 uSunDir;
uniform float uSunRadius;   // radians
uniform vec3 uMoonPos;      // Earth radii
uniform float uMoonRadius;  // Earth radii
uniform float uStars;       // 1 draws the stars and the Milky Way, 0 hides them
uniform float uBodies;      // 1 draws the Sun and the Moon, 0 hides them
uniform sampler2D uMilkyWay;   // equirectangular, see MILKY_WAY_FRAGMENT_SHADER
uniform float uAirLight;    // the strength of the sunlight in the air

${NOISE}
${scatteringCode(12, 3)}
// Star colour from hot (0, blue-white) to cool (1, orange).
vec3 starColor(float t) {
    vec3 hot = vec3(0.62, 0.72, 1.0);
    vec3 sunLike = vec3(1.0, 0.94, 0.86);
    vec3 cool = vec3(1.0, 0.68, 0.42);
    return mix(mix(hot, sunLike, smoothstep(0.0, 0.55, t)), cool, smoothstep(0.6, 1.0, t));
}

// One layer of stars on a cube map of the sky. Each cell holds one star at most.
vec3 starLayer(vec2 uv, float face, float scale, float chance, float brightness, float shape,
               float metric, float pixelAngle, float layer) {
    vec2 grid = uv * scale;
    vec2 cell = floor(grid);
    vec3 key = vec3(cell, face * 97.0 + layer * 13.0);
    if (hash13(key * 1.31 + 5.7) > chance) return vec3(0.0);

    vec3 h = hash33(key);
    vec3 g = hash33(key + 11.0);
    // A wide random place, so the cells do not show as a grid. A small margin keeps the point in its cell.
    vec2 star = cell + 0.08 + h.xy * 0.84;
    float pixels = length(grid - star) / scale * metric / pixelAngle;

    float flux = brightness * pow(g.x, shape);
    // A point spread of about one pixel, wider for a bright star.
    float sigma = (0.55 + 0.9 * sqrt(flux)) * uPixelRatio;
    float core = exp(-pixels * pixels / (2.0 * sigma * sigma));
    float halo = 0.06 * flux * exp(-pixels / (4.0 * uPixelRatio));
    return starColor(g.y) * flux * (core + halo);
}

vec3 stars(vec3 dir, float pixelAngle, float band) {
    vec3 a = abs(dir);
    vec2 uv;
    float face;
    if (a.x >= a.y && a.x >= a.z) {
        uv = dir.yz / a.x;
        face = dir.x > 0.0 ? 0.0 : 1.0;
    } else if (a.y >= a.z) {
        uv = dir.xz / a.y;
        face = dir.y > 0.0 ? 2.0 : 3.0;
    } else {
        uv = dir.xy / a.z;
        face = dir.z > 0.0 ? 4.0 : 5.0;
    }
    // The angle of one unit of the cube face, near this point.
    float metric = 1.0 / (1.0 + 0.5 * dot(uv, uv));

    vec3 color = vec3(0.0);
    color += starLayer(uv, face, 14.0, 0.3, 2.5, 5.0, metric, pixelAngle, 0.0);
    color += starLayer(uv, face, 45.0, 0.22, 0.4, 4.0, metric, pixelAngle, 1.0);
    color += starLayer(uv, face, 120.0, 0.1, 0.06, 2.0, metric, pixelAngle, 2.0);
    // Faint far stars, mostly in the Milky Way band.
    color += starLayer(uv, face, 300.0, 0.25 * band, 0.025, 1.0, metric, pixelAngle, 3.0);
    return color;
}

// How much of the Sun the Earth leaves in view: 0 behind the Earth, 1 in the open.
float sunVisible() {
    float along = dot(uCameraPos, uSunDir);
    if (along > 0.0) return 1.0;
    float miss = length(uCameraPos - along * uSunDir);
    float edge = uSunRadius * length(uCameraPos);
    return smoothstep(1.0 - edge, 1.0 + edge, miss);
}

vec3 sun(vec3 dir, float pixelAngle, float visible) {
    if (visible <= 0.0) return vec3(0.0);
    float angle = acos(clamp(dot(dir, uSunDir), -1.0, 1.0));
    float x = angle / uSunRadius;
    float slowTime = uTime * 0.15;

    vec3 axis = abs(uSunDir.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    vec3 side = normalize(cross(uSunDir, axis));
    vec3 other = cross(uSunDir, side);
    vec2 offset = vec2(dot(dir, side), dot(dir, other)) / uSunRadius;

    vec3 color = vec3(0.0);

    // The disc: limb darkening and a slow shimmer of the surface.
    if (x < 1.2) {
        float mu = sqrt(max(1.0 - x * x, 0.0));
        float limb = 1.0 - 0.62 * (1.0 - mu) - 0.18 * (1.0 - mu) * (1.0 - mu);
        float granules = 0.9 + 0.1 * noise(vec3(offset * 11.0, slowTime * 2.0));
        vec3 surface = mix(vec3(1.0, 0.62, 0.32), vec3(1.0, 0.97, 0.92), mu);
        float edgePixels = (angle - uSunRadius) / pixelAngle;
        color += surface * limb * granules * 40.0 * smoothstep(0.75, -0.75, edgePixels);
    }

    // The corona: streamers that change slowly, and fall off fast.
    if (x >= 1.0 && x < 5.0) {
        float around = atan(offset.y, offset.x);
        float streamers = fbm(vec3(cos(around) * 2.5, sin(around) * 2.5, slowTime * 0.4));
        color += vec3(1.0, 0.86, 0.68) * exp(-(x - 1.0) * 3.2) * (0.5 + 1.2 * streamers * streamers) * 1.6;
    }

    // The bloom of the lens, by angle, so a larger disc does not light the whole sky.
    float near = angle / 0.006;
    float bloom = 0.9 / (1.0 + near * near * 1.6) + 0.05 * exp(-angle / 0.04);
    color += vec3(1.0, 0.78, 0.52) * bloom * 0.3;
    return color * visible;
}

// The Moon: a sphere at its true place and size, lit by the Sun. Alpha is its cover of the pixel.
vec4 moon(vec3 dir, float pixelAngle) {
    vec3 toMoon = uMoonPos - uCameraPos;
    float distance = dot(toMoon, dir);
    if (distance <= 0.0) return vec4(0.0);
    vec3 closest = uCameraPos + dir * distance;
    float miss = length(closest - uMoonPos);
    float edgePixels = (miss - uMoonRadius) / (pixelAngle * distance);
    float cover = smoothstep(0.75, -0.75, edgePixels);
    if (cover <= 0.0) return vec4(0.0);

    vec3 normal;
    float h = uMoonRadius * uMoonRadius - miss * miss;
    if (h > 0.0) {
        normal = normalize(closest - dir * sqrt(h) - uMoonPos);
    } else {
        normal = normalize(closest - uMoonPos);
    }

    // The Moon shows one face to the Earth: a frame with z toward the Earth.
    vec3 faceZ = normalize(-uMoonPos);
    vec3 faceX = normalize(cross(vec3(0.0, 0.0, 1.0), faceZ));
    vec3 faceY = cross(faceZ, faceX);
    vec3 local = vec3(dot(normal, faceX), dot(normal, faceY), dot(normal, faceZ));

    float maria = smoothstep(0.48, 0.66, fbm(local * 1.8 + 3.0));
    float craters = fbm(local * 16.0 + 7.0);
    float albedo = mix(0.95, 0.55, maria) * (0.85 + 0.3 * craters);

    float light = max(dot(normal, uSunDir), 0.0);
    // The lunar soil scatters light back, so a full Moon looks flat, not round.
    float lit = mix(light, sqrt(light), 0.5);
    vec3 color = vec3(0.96, 0.94, 0.9) * albedo * lit * 1.1;
    // Earthshine on the dark part.
    color += vec3(0.35, 0.45, 0.6) * albedo * 0.006;
    return vec4(color, cover);
}

void main() {
    vec2 pixel = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y);
    vec2 ndc = (pixel - uResolution * 0.5) / (uResolution.y * 0.5);
    vec3 dir = normalize(uForward + uRight * ndc.x * uTanHalfFov - uUp * ndc.y * uTanHalfFov);
    float pixelAngle = 2.0 * uTanHalfFov / uResolution.y;

    // The stars are fixed in the sky frame, which turns with the sidereal time.
    float c = cos(uSidereal);
    float s = sin(uSidereal);
    vec3 skyDir = vec3(c * dir.x - s * dir.y, s * dir.x + c * dir.y, dir.z);

    vec3 color = vec3(0.0004, 0.0005, 0.0012);
    if (uStars > 0.5) {
        vec2 skyPlace = vec2(atan(skyDir.y, skyDir.x) / 6.2831853 + 0.5, asin(clamp(skyDir.z, -1.0, 1.0)) / 3.14159265 + 0.5);
        vec4 milky = texture2D(uMilkyWay, skyPlace);
        color += milky.rgb * milky.rgb / ${MILKY_WAY_SCALE};
        color += stars(skyDir, pixelAngle, milky.a);
    }
    if (uBodies > 0.5) {
        color += sun(dir, pixelAngle, sunVisible());
        // The Moon hides the stars behind it.
        vec4 moonColor = moon(dir, pixelAngle);
        color = mix(color, moonColor.rgb, moonColor.a);
    }

    // The air around the globe. Over the globe the map covers this layer, so skip that part.
    vec2 groundHit = sphereHits(uCameraPos, dir, 1.0);
    if (!(groundHit.x < groundHit.y && groundHit.x > 0.0)) color += scattering(uCameraPos, dir) * uAirLight;

    // Tone map, then to sRGB, then dither against banding.
    color = 1.0 - exp(-color * 1.1);
    color = pow(color, vec3(1.0 / 2.2));
    color += (hash13(vec3(pixel, fract(uTime) * 61.0)) - 0.5) / 255.0;
    gl_FragColor = vec4(color, 1.0);
}
`;

/**
 * The layer over the globe: the atmosphere on the face of the globe near its
 * edge, a soft night side and a warm band at the line between day and night.
 * The canvas has premultiplied alpha: the alpha darkens the map below, and the
 * colour adds light. The camera is the camera of the sky, so the edge matches.
 */
export const GLOBE_OVERLAY_FRAGMENT_SHADER = `
precision highp float;

uniform vec2 uResolution;
uniform float uPixelRatio;
uniform float uTanHalfFov;
uniform vec3 uCameraPos;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uSunDir;
// 0 shows no night side, 1 the full night shade.
uniform float uNightShade;
// The strength of the air over the globe. Below 1, so the data stays readable.
uniform float uAirLight;

${scatteringCode(8, 3)}

void main() {
    vec2 pixel = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y);
    vec2 ndc = (pixel - uResolution * 0.5) / (uResolution.y * 0.5);
    vec3 dir = normalize(uForward + uRight * ndc.x * uTanHalfFov - uUp * ndc.y * uTanHalfFov);
    float pixelAngle = 2.0 * uTanHalfFov / uResolution.y;

    // The ray and the Earth.
    float along = -dot(uCameraPos, dir);
    vec3 closest = uCameraPos + dir * along;
    float miss = length(closest);
    float cover = smoothstep(0.75, -0.75, (miss - 1.0) / (pixelAngle * along));
    if (cover <= 0.0) {
        gl_FragColor = vec4(0.0);
        return;
    }
    float h = sqrt(max(1.0 - miss * miss, 0.0));
    vec3 normal = normalize(closest - dir * h);
    float facing = max(dot(normal, -dir), 0.0);
    float day = smoothstep(-0.1, 0.15, dot(normal, uSunDir));

    // The air between the camera and the ground: thin in the middle, thick at the edge.
    vec3 air = scattering(uCameraPos, dir) * uAirLight;

    // The night side, and a soft darkening of the edge on the day side, for depth.
    float shade = max((1.0 - day) * uNightShade, 0.15 * pow(1.0 - facing, 2.0));

    gl_FragColor = vec4(air * cover, shade * cover);
}
`;
