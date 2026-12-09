import { describe, expect, it } from "vitest";
import { detectCoordinateColumns } from "../coordinate-columns";

function pairOf(names: string[]): [string | null, string | null] {
    const detection = detectCoordinateColumns(names);
    return [detection.latitude?.name ?? null, detection.longitude?.name ?? null];
}

describe("detectCoordinateColumns", () => {
    it("finds the Darwin Core decimal pair", () => {
        expect(pairOf(["scientificName", "decimalLatitude", "decimalLongitude"])).toEqual([
            "decimalLatitude",
            "decimalLongitude"
        ]);
    });

    it("finds the decimal pair in lower case", () => {
        expect(pairOf(["decimallatitude", "decimallongitude"])).toEqual([
            "decimallatitude",
            "decimallongitude"
        ]);
    });

    it("prefers an exact name to a prefixed name", () => {
        expect(pairOf(["decimalLatitude", "latitude", "longitude"])).toEqual([
            "latitude",
            "longitude"
        ]);
    });

    it("rejects the verbatim columns", () => {
        expect(pairOf(["verbatimLatitude", "verbatimLongitude"])).toEqual([null, null]);
        expect(
            pairOf(["verbatimLatitude", "decimalLatitude", "verbatimLongitude", "decimalLongitude"])
        ).toEqual(["decimalLatitude", "decimalLongitude"]);
    });

    it("finds camelCase tokens", () => {
        expect(pairOf(["stationLat", "stationLon"])).toEqual(["stationLat", "stationLon"]);
        expect(pairOf(["GPSLatitude", "GPSLongitude"])).toEqual(["GPSLatitude", "GPSLongitude"]);
    });

    it("rejects bounding-box columns", () => {
        expect(pairOf(["maximumLatitude", "minimumLongitude"])).toEqual([null, null]);
        expect(pairOf(["latitudeMin", "latitudeMax", "longitudeMin", "longitudeMax"])).toEqual([
            null,
            null
        ]);
        expect(pairOf(["minLat", "maxLat", "minLon", "maxLon"])).toEqual([null, null]);
        expect(pairOf(["min_lat", "max_lat", "min_lon", "max_lon"])).toEqual([null, null]);
    });

    it("keeps the existing name rules", () => {
        expect(pairOf(["LATITUDE", "LONGITUDE"])).toEqual(["LATITUDE", "LONGITUDE"]);
        expect(pairOf(["lat_dd", "lon_dd"])).toEqual(["lat_dd", "lon_dd"]);
        expect(pairOf(["latitude_qc", "latitude", "longitude"])).toEqual(["latitude", "longitude"]);
        expect(pairOf(["decimalLatitude_qc", "decimalLongitude_qc"])).toEqual([null, null]);
    });
});
