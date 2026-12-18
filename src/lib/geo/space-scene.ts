/**
 * The space scene behind the globe, at true scale. Everything is in one
 * Earth-fixed frame, in Earth radii: x toward 0° N 0° E, y toward 0° N 90° E,
 * z toward the north pole. The camera, the Sun and the Moon sit at their real
 * places for the current time. `SpaceBackdrop.svelte` draws the scene.
 */
import type { SkySpecification } from "maplibre-gl";

export type Vec3 = [number, number, number];

const DEG = Math.PI / 180;
/** The mean radius of the Earth, km. */
export const EARTH_RADIUS_KM = 6371;
/** The radius of the Moon, in Earth radii. */
export const MOON_RADIUS = 1737.4 / EARTH_RADIUS_KM;
/** The angular radius of the Sun seen from the Earth, radians. */
export const SUN_ANGULAR_RADIUS = 0.00465;
/**
 * The Sun and the Moon show larger than true, so they read on the screen. One
 * factor for both keeps their sizes in true proportion. Their places stay true.
 */
export const BODY_DISPLAY_SCALE = 4;

/** The vertical field of view of MapLibre: 36.87°. */
export const TAN_HALF_FOV = Math.tan((36.87 / 2) * DEG);

/**
 * The MapLibre sky: transparent, with no atmosphere. The MapLibre atmosphere
 * scatters light over the face of the globe and hides the data. The backdrop
 * draws a glow behind the globe instead, so only the rim glows.
 */
export const SPACE_SKY: SkySpecification = {
    "sky-color": "rgba(0, 0, 0, 0)",
    "horizon-color": "rgba(0, 0, 0, 0)",
    "fog-color": "rgba(0, 0, 0, 0)",
    "atmosphere-blend": 0
};

/** The camera and the globe on the screen, for one frame of the backdrop. */
export interface SpaceView {
    lng: number;
    lat: number;
    /** Degrees clockwise from north. */
    bearing: number;
    /** The distance from the camera to the centre of the Earth, in Earth radii. */
    distance: number;
    /** The centre of the globe, in CSS pixels from the top left of the map. */
    x: number;
    y: number;
    /** The radius of the visible disc of the globe, in CSS pixels. */
    radius: number;
    /** The time of the scene in epoch milliseconds, or null for the current time. */
    time: number | null;
}

/** The radius of the globe sphere in pixels. MapLibre scales the globe with the latitude of the centre. */
export function globeSphereRadius(worldSize: number, latitude: number): number {
    return worldSize / (2 * Math.PI) / Math.cos(latitude * DEG);
}

/**
 * The radius of the visible disc of the globe. The camera has a perspective,
 * so the disc is a little smaller than the sphere: the edge is the tangent from
 * the camera.
 */
export function globeDiscRadius(
    worldSize: number,
    latitude: number,
    cameraToCenterDistance: number
): number {
    const sphere = globeSphereRadius(worldSize, latitude);
    const camera = cameraToCenterDistance;
    return (camera * sphere) / Math.sqrt(camera * camera + 2 * camera * sphere);
}

/** The camera distance to the centre of the Earth, in Earth radii. */
export function cameraDistance(
    worldSize: number,
    latitude: number,
    cameraToCenterDistance: number
): number {
    return 1 + cameraToCenterDistance / globeSphereRadius(worldSize, latitude);
}

/** The unit vector of a place, in the Earth-fixed frame. */
export function unitOf(lngDegrees: number, latDegrees: number): Vec3 {
    const lng = lngDegrees * DEG;
    const lat = latDegrees * DEG;
    return [Math.cos(lat) * Math.cos(lng), Math.cos(lat) * Math.sin(lng), Math.sin(lat)];
}

/** The camera of the globe: its place, the view direction and the screen axes. */
export interface CameraBasis {
    position: Vec3;
    forward: Vec3;
    right: Vec3;
    up: Vec3;
}

/** The camera above a map centre, looking at the centre of the Earth. A pitch is not part of it. */
export function cameraBasis(
    view: Pick<SpaceView, "lng" | "lat" | "bearing" | "distance">
): CameraBasis {
    const out = unitOf(view.lng, view.lat);
    const lng = view.lng * DEG;
    const lat = view.lat * DEG;
    const east: Vec3 = [-Math.sin(lng), Math.cos(lng), 0];
    const north: Vec3 = [
        -Math.sin(lat) * Math.cos(lng),
        -Math.sin(lat) * Math.sin(lng),
        Math.cos(lat)
    ];
    const bearing = view.bearing * DEG;
    const cos = Math.cos(bearing);
    const sin = Math.sin(bearing);
    return {
        position: [out[0] * view.distance, out[1] * view.distance, out[2] * view.distance],
        forward: [-out[0], -out[1], -out[2]],
        up: [
            north[0] * cos + east[0] * sin,
            north[1] * cos + east[1] * sin,
            north[2] * cos + east[2] * sin
        ],
        right: [
            east[0] * cos - north[0] * sin,
            east[1] * cos - north[1] * sin,
            east[2] * cos - north[2] * sin
        ]
    };
}

/** Days since J2000.0 (2000-01-01 12:00). The difference of TT and UTC is too small to matter here. */
export function daysSinceJ2000(time: Date): number {
    return time.getTime() / 86_400_000 + 2440587.5 - 2451545.0;
}

/** The Greenwich mean sidereal time, radians. It turns the sky frame into the Earth-fixed frame. */
export function siderealAngle(time: Date): number {
    const degrees = 280.46061837 + 360.98564736629 * daysSinceJ2000(time);
    return (((degrees % 360) + 360) % 360) * DEG;
}

function obliquity(days: number): number {
    return (23.439 - 0.00000036 * days) * DEG;
}

/** Ecliptic longitude and latitude to the equatorial (sky) frame. */
function eclipticToEquatorial(lon: number, lat: number, days: number): Vec3 {
    const e = obliquity(days);
    const x = Math.cos(lat) * Math.cos(lon);
    const y = Math.cos(lat) * Math.sin(lon);
    const z = Math.sin(lat);
    return [x, y * Math.cos(e) - z * Math.sin(e), y * Math.sin(e) + z * Math.cos(e)];
}

/** Turn a vector of the sky frame into the Earth-fixed frame. */
export function skyToEarth(vector: Vec3, sidereal: number): Vec3 {
    const cos = Math.cos(sidereal);
    const sin = Math.sin(sidereal);
    return [cos * vector[0] + sin * vector[1], -sin * vector[0] + cos * vector[1], vector[2]];
}

/** The direction of the Sun, Earth-fixed. Accurate to about 0.01°. */
export function sunDirection(time: Date): Vec3 {
    const days = daysSinceJ2000(time);
    const g = (357.529 + 0.98560028 * days) * DEG;
    const q = 280.459 + 0.98564736 * days;
    const lon = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
    return skyToEarth(eclipticToEquatorial(lon, 0, days), siderealAngle(time));
}

/**
 * The place of the Moon, Earth-fixed, in Earth radii from the centre. The main
 * terms of the lunar theory give about 0.3° and 1% of the distance.
 */
export function moonPosition(time: Date): Vec3 {
    const days = daysSinceJ2000(time);
    const L = (218.316 + 13.176396 * days) * DEG;
    const M = (134.963 + 13.064993 * days) * DEG;
    const F = (93.272 + 13.22935 * days) * DEG;
    const D = (297.85 + 12.190749 * days) * DEG;
    const Ms = (357.529 + 0.98560028 * days) * DEG;

    const lon =
        L +
        (6.289 * Math.sin(M) +
            1.274 * Math.sin(2 * D - M) +
            0.658 * Math.sin(2 * D) +
            0.214 * Math.sin(2 * M) -
            0.186 * Math.sin(Ms)) *
            DEG;
    const lat = (5.128 * Math.sin(F) + 0.281 * Math.sin(M + F) + 0.278 * Math.sin(M - F)) * DEG;
    const km = 385001 - 20905 * Math.cos(M) - 3699 * Math.cos(2 * D - M) - 2956 * Math.cos(2 * D);

    const direction = skyToEarth(eclipticToEquatorial(lon, lat, days), siderealAngle(time));
    const radii = km / EARTH_RADIUS_KM;
    return [direction[0] * radii, direction[1] * radii, direction[2] * radii];
}

function equatorial(raDegrees: number, decDegrees: number): Vec3 {
    const ra = raDegrees * DEG;
    const dec = decDegrees * DEG;
    return [Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)];
}

/** The north pole and the centre of the Milky Way, in the sky frame (J2000). */
export const GALACTIC_NORTH: Vec3 = equatorial(192.859, 27.128);
export const GALACTIC_CENTRE: Vec3 = equatorial(266.405, -28.936);

function subtract(a: Vec3, b: Vec3): Vec3 {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(v: Vec3): Vec3 {
    const length = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / length, v[1] / length, v[2] / length];
}

/** A body of the scene: a point (the Moon, Earth radii) or a direction at infinity (the Sun). */
export type SpaceTarget = { point: Vec3 } | { direction: Vec3 };

/** The direction and the distance from the camera to a target. The distance of a direction is infinite. */
function sightOf(camera: Vec3, target: SpaceTarget): { direction: Vec3; distance: number } {
    if ("direction" in target)
        return { direction: normalize(target.direction), distance: Infinity };
    const offset = subtract(target.point, camera);
    return { direction: normalize(offset), distance: Math.hypot(offset[0], offset[1], offset[2]) };
}

/** True when the Earth stands between the camera and the target. */
export function behindEarth(camera: Vec3, target: SpaceTarget): boolean {
    const { direction, distance } = sightOf(camera, target);
    const along = -dot(camera, direction);
    if (along <= 0 || along >= distance) return false;
    const closest: Vec3 = [
        camera[0] + direction[0] * along,
        camera[1] + direction[1] * along,
        camera[2] + direction[2] * along
    ];
    return Math.hypot(closest[0], closest[1], closest[2]) < 1;
}

/** A target on the screen, in CSS pixels. */
export interface ScreenPlace {
    x: number;
    y: number;
    /** True when the target is inside the screen and in front of the camera. */
    inView: boolean;
    /** True when the Earth hides the target. */
    hidden: boolean;
    /** The direction from the screen centre to the target, radians, clockwise from up. */
    heading: number;
    /** The distance from the camera, Earth radii. Infinite for the Sun. */
    distance: number;
}

/** Where a target is on a screen of `width` × `height` CSS pixels, by the projection of the backdrop. */
export function screenPlace(
    basis: CameraBasis,
    target: SpaceTarget,
    width: number,
    height: number
): ScreenPlace {
    const { direction, distance } = sightOf(basis.position, target);
    const ahead = dot(direction, basis.forward);
    const across = dot(direction, basis.right);
    const down = -dot(direction, basis.up);
    const hidden = behindEarth(basis.position, target);
    const heading = Math.atan2(across, -down);

    if (ahead <= 0) return { x: NaN, y: NaN, inView: false, hidden, heading, distance };

    const scale = height / 2 / TAN_HALF_FOV;
    const x = width / 2 + (across / ahead) * scale;
    const y = height / 2 + (down / ahead) * scale;
    const inView = x >= 0 && x <= width && y >= 0 && y <= height;
    return { x, y, inView, hidden, heading, distance };
}

/**
 * The point on the edge of a `width` × `height` box, `margin` pixels inside,
 * along a heading from the centre (clockwise from up).
 */
export function edgePoint(
    heading: number,
    width: number,
    height: number,
    margin: number
): { x: number; y: number } {
    const dx = Math.sin(heading);
    const dy = -Math.cos(heading);
    const halfWidth = width / 2 - margin;
    const halfHeight = height / 2 - margin;
    const reach = Math.min(
        Math.abs(dx) > 1e-9 ? halfWidth / Math.abs(dx) : Infinity,
        Math.abs(dy) > 1e-9 ? halfHeight / Math.abs(dy) : Infinity
    );
    return { x: width / 2 + dx * reach, y: height / 2 + dy * reach };
}

function placeOfUnit(v: Vec3): { lng: number; lat: number } {
    return {
        lng: Math.atan2(v[1], v[0]) / DEG,
        lat: Math.asin(Math.max(-1, Math.min(1, v[2]))) / DEG
    };
}

/**
 * The map centre that shows a target beside the globe: the camera turns away
 * from the target until it stands between the rim of the globe and the edge of
 * the screen. The search starts behind the Earth and moves toward the current
 * centre, so the globe turns as little as it can.
 */
export function centreToSee(
    target: SpaceTarget,
    current: { lng: number; lat: number },
    distance: number
): { lng: number; lat: number } {
    let toward: Vec3;
    if ("direction" in target) {
        toward = normalize(target.direction);
    } else {
        toward = normalize(target.point);
    }
    const start: Vec3 = [-toward[0], -toward[1], -toward[2]];
    const here = unitOf(current.lng, current.lat);

    // The great circle from behind the Earth toward the current centre.
    let side = subtract(here, [
        start[0] * dot(here, start),
        start[1] * dot(here, start),
        start[2] * dot(here, start)
    ]);
    if (Math.hypot(side[0], side[1], side[2]) < 1e-6)
        side = Math.abs(start[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    side = normalize(
        subtract(side, [
            start[0] * dot(side, start),
            start[1] * dot(side, start),
            start[2] * dot(side, start)
        ])
    );

    const globeAngle = Math.asin(1 / distance);
    const wanted = (globeAngle + Math.atan(TAN_HALF_FOV)) / 2;

    let best = placeOfUnit(start);
    let bestScore = Infinity;
    for (let step = 0; step <= 360; step++) {
        const angle = step * 0.25 * DEG;
        const unit: Vec3 = [
            start[0] * Math.cos(angle) + side[0] * Math.sin(angle),
            start[1] * Math.cos(angle) + side[1] * Math.sin(angle),
            start[2] * Math.cos(angle) + side[2] * Math.sin(angle)
        ];
        const place = placeOfUnit(unit);
        const basis = cameraBasis({ ...place, bearing: 0, distance });
        if (behindEarth(basis.position, target)) continue;
        const sight = sightOf(basis.position, target).direction;
        const offAxis = Math.acos(Math.max(-1, Math.min(1, dot(sight, basis.forward))));
        const score = Math.abs(offAxis - wanted);
        if (score < bestScore) {
            bestScore = score;
            best = place;
        }
    }
    return best;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** The minutes since midnight UTC. */
export function minutesOfDay(time: number): number {
    return Math.floor((((time % DAY_MS) + DAY_MS) % DAY_MS) / MINUTE_MS);
}

/** The same UTC day, at a new time of day. */
export function withMinutesOfDay(time: number, minutes: number): number {
    const midnight = time - (((time % DAY_MS) + DAY_MS) % DAY_MS);
    return midnight + Math.round(minutes) * MINUTE_MS;
}

/** The UTC date as `YYYY-MM-DD`, for a date input. */
export function dateOfTime(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
}

/** A new UTC date (`YYYY-MM-DD`) at the same time of day. An invalid date keeps the time. */
export function withDate(time: number, date: string): number {
    const midnight = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(midnight)) return time;
    return midnight + minutesOfDay(time) * MINUTE_MS;
}

/** The play speeds of the scene time, in scene seconds per real second. */
export const SPACE_SPEEDS = [
    { id: "tenMinutes", rate: 600 },
    { id: "hour", rate: 3_600 },
    { id: "sixHours", rate: 21_600 },
    { id: "day", rate: 86_400 }
] as const;

export type SpaceSpeedId = (typeof SPACE_SPEEDS)[number]["id"];

export const DEFAULT_SPACE_SPEED: SpaceSpeedId = "hour";

/** Scene milliseconds per real millisecond for a speed. */
export function speedRate(id: SpaceSpeedId): number {
    return SPACE_SPEEDS.find((speed) => speed.id === id)?.rate ?? 3_600;
}
