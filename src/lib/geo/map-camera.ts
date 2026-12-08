/**
 * The camera of the map viewer. The values match the MapLibre camera options.
 * `center` is [longitude, latitude].
 */
export interface MapCameraState {
    center: [number, number];
    zoom: number;
    bearing: number;
    pitch: number;
}
