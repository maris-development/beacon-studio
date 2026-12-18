import { describe, expect, it } from "vitest";
import {
    SPACE_SPEEDS,
    speedRate,
    dateOfTime,
    minutesOfDay,
    withDate,
    withMinutesOfDay,
    cameraBasis,
    cameraDistance,
    centreToSee,
    edgePoint,
    screenPlace,
    globeDiscRadius,
    moonPosition,
    sunDirection,
    unitOf,
    type Vec3
} from "../space-scene";

function length(v: Vec3): number {
    return Math.hypot(v[0], v[1], v[2]);
}

function dot(a: Vec3, b: Vec3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function angleDegrees(a: Vec3, b: Vec3): number {
    return (Math.acos(Math.min(1, dot(a, b) / (length(a) * length(b)))) * 180) / Math.PI;
}

/** The latitude and longitude of the point under a direction. */
function placeOf(v: Vec3): { lat: number; lng: number } {
    const r = length(v);
    return {
        lat: (Math.asin(v[2] / r) * 180) / Math.PI,
        lng: (Math.atan2(v[1], v[0]) * 180) / Math.PI
    };
}

describe("sunDirection", () => {
    it("is over the equator near 0° at noon UTC of the March equinox", () => {
        const place = placeOf(sunDirection(new Date("2024-03-20T12:00:00Z")));
        expect(Math.abs(place.lat)).toBeLessThan(0.5);
        expect(Math.abs(place.lng)).toBeLessThan(3);
    });

    it("is over the Tropic of Cancer at the June solstice", () => {
        const place = placeOf(sunDirection(new Date("2024-06-20T20:51:00Z")));
        expect(place.lat).toBeCloseTo(23.44, 0);
    });
});

describe("moonPosition", () => {
    it("lies between 55 and 64 Earth radii", () => {
        for (let day = 0; day < 30; day++) {
            const distance = length(moonPosition(new Date(Date.UTC(2025, 0, 1 + day))));
            expect(distance).toBeGreaterThan(55);
            expect(distance).toBeLessThan(64);
        }
    });

    it("covers the Sun at the total eclipse of 8 April 2024", () => {
        const time = new Date("2024-04-08T18:18:00Z");
        const sun = sunDirection(time);
        const moon = moonPosition(time);
        // Seen from the centre of the Earth, the two are within about 1°.
        expect(angleDegrees(sun, moon)).toBeLessThan(1.2);
    });

    it("is opposite the Sun at the full Moon of 17 October 2024", () => {
        const time = new Date("2024-10-17T11:26:00Z");
        expect(angleDegrees(sunDirection(time), moonPosition(time))).toBeGreaterThan(175);
    });
});

describe("cameraBasis", () => {
    it("looks at the centre of the Earth with orthogonal axes", () => {
        const basis = cameraBasis({ lng: 30, lat: 40, bearing: 25, distance: 10 });
        expect(length(basis.position)).toBeCloseTo(10);
        expect(dot(basis.forward, basis.right)).toBeCloseTo(0);
        expect(dot(basis.forward, basis.up)).toBeCloseTo(0);
        expect(dot(basis.right, basis.up)).toBeCloseTo(0);
    });

    it("has north up and east right with no bearing", () => {
        const basis = cameraBasis({ lng: 0, lat: 0, bearing: 0, distance: 5 });
        expect(basis.up[2]).toBeCloseTo(1);
        expect(basis.right[1]).toBeCloseTo(1);
        expect(basis.forward).toEqual(unitOf(0, 0).map((value) => -value));
    });
});

describe("globe size", () => {
    it("gives a disc smaller than the sphere, because of the perspective", () => {
        const worldSize = 512 * 2;
        const sphere = worldSize / (2 * Math.PI);
        const radius = globeDiscRadius(worldSize, 0, 700);
        expect(radius).toBeLessThan(sphere);
        expect(radius).toBeGreaterThan(sphere * 0.8);
    });

    it("puts the camera further away at a lower zoom", () => {
        expect(cameraDistance(512, 0, 700)).toBeGreaterThan(cameraDistance(4096, 0, 700));
    });
});

describe("screenPlace", () => {
    const basis = cameraBasis({ lng: 0, lat: 0, bearing: 0, distance: 8 });

    it("puts a point straight ahead in the middle of the screen", () => {
        const place = screenPlace(basis, { point: [-60, 0, 0] }, 800, 600);
        expect(place.x).toBeCloseTo(400);
        expect(place.y).toBeCloseTo(300);
        expect(place.inView).toBe(true);
        // The Earth stands between the camera and the point.
        expect(place.hidden).toBe(true);
    });

    it("puts a direction to the north above the middle", () => {
        const place = screenPlace(basis, { direction: [-1, 0, 0.3] }, 800, 600);
        expect(place.y).toBeLessThan(300);
        expect(place.hidden).toBe(false);
        expect(place.heading).toBeCloseTo(0);
    });

    it("marks a target behind the camera as out of view", () => {
        const place = screenPlace(basis, { direction: [1, 0.2, 0] }, 800, 600);
        expect(place.inView).toBe(false);
    });
});

describe("edgePoint", () => {
    it("puts up at the top edge and right at the right edge", () => {
        expect(edgePoint(0, 800, 600, 20)).toEqual({ x: 400, y: 20 });
        const right = edgePoint(Math.PI / 2, 800, 600, 20);
        expect(right.x).toBeCloseTo(780);
        expect(right.y).toBeCloseTo(300);
    });
});

describe("centreToSee", () => {
    it("shows the target beside the globe, not behind it", () => {
        const target = { direction: unitOf(40, 10) };
        const centre = centreToSee(target, { lng: 0, lat: 0 }, 8);
        const basis = cameraBasis({ ...centre, bearing: 0, distance: 8 });
        const place = screenPlace(basis, target, 1000, 800);
        expect(place.inView).toBe(true);
        expect(place.hidden).toBe(false);
    });

    it("shows the Moon at its true distance", () => {
        const time = new Date("2025-06-01T00:00:00Z");
        const target = { point: moonPosition(time) };
        const centre = centreToSee(target, { lng: 120, lat: -30 }, 7);
        const basis = cameraBasis({ ...centre, bearing: 0, distance: 7 });
        const place = screenPlace(basis, target, 1000, 800);
        expect(place.inView).toBe(true);
        expect(place.hidden).toBe(false);
    });
});

describe("scene time", () => {
    const time = Date.parse("2024-04-08T18:17:30Z");

    it("reads the minutes of the UTC day", () => {
        expect(minutesOfDay(time)).toBe(18 * 60 + 17);
    });

    it("moves the time of day and keeps the date", () => {
        expect(new Date(withMinutesOfDay(time, 6 * 60)).toISOString()).toBe(
            "2024-04-08T06:00:00.000Z"
        );
    });

    it("moves the date and keeps the time of day", () => {
        expect(dateOfTime(time)).toBe("2024-04-08");
        expect(new Date(withDate(time, "2025-12-21")).toISOString()).toBe(
            "2025-12-21T18:17:00.000Z"
        );
    });

    it("keeps the time for an invalid date", () => {
        expect(withDate(time, "")).toBe(time);
    });
});

describe("speedRate", () => {
    it("gives the rate of each speed", () => {
        expect(speedRate("hour")).toBe(3_600);
        expect(speedRate("day")).toBe(86_400);
        expect(SPACE_SPEEDS.map((speed) => speed.rate)).toEqual([600, 3_600, 21_600, 86_400]);
    });
});
