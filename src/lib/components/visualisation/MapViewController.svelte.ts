/**
 * MapViewController — everything the map viewer does with MapLibre, deck.gl and
 * the query result. The page keeps only its markup, the query effect and the
 * bindings to this class.
 *
 * The class owns two kinds of state:
 *
 *   Plain fields   the map, the overlay, the deck.gl layer, the popup and the
 *                  display table. These are handles, not view data. Reactivity
 *                  on them would redraw the map for no reason.
 *   Rune fields    the row count, the column list, the chosen data column and
 *                  the colour scale. The page and the Legend bind to these.
 *
 * Notes that the code depends on:
 * - deck.gl writes an inline cursor on the MapLibre canvas on every frame, so
 *   CSS cannot change it. Use {@link setCursor}.
 * - `MapboxOverlay.setProps({ layers })` replaces the whole layer array. Any
 *   other overlay must therefore use MapLibre layers, not deck.gl layers.
 */
import { MapboxOverlay } from "@deck.gl/mapbox";
import { GeoArrowScatterplotLayer } from "@geoarrow/deck.gl-layers";
import maplibregl, { NavigationControl } from "maplibre-gl";
// Required. Without it the controls have no styling, the canvas stays in the
// normal flow (so the map grows on every resize), and the draw tools get the
// wrong pointer coordinates.
import "maplibre-gl/dist/maplibre-gl.css";
import * as ApacheArrow from "apache-arrow";
import { unmount } from "svelte";
import { isAbortError, queryStore, type DatasetEntry } from "@/stores/query-store.svelte";
import type { BeaconNode, Select as QuerySelect } from "@/beacon-api/types";
import { isSqlRunQuery, type RunQuery } from "@/query/run-query";
import { ApacheArrowUtils } from "@/arrow-utils";
import { getSettings } from "@/stores/settings";
import { resolvedTheme } from "@/services/theme";
import {
    basemapUrl,
    basemapUrlsOf,
    COASTLINE_SOURCE,
    coastlineBeforeLayerId,
    followBasemapTheme,
    pointsBeforeLayerId
} from "@/geo/basemap";
import {
    DEFAULT_SEA_FLOOR,
    DEFAULT_SEA_FLOOR_OPACITY,
    hillshadePaint,
    normaliseSeaFloor,
    normaliseSeaFloorOpacity,
    SEA_FLOOR_PREFIX,
    SEA_FLOOR_SOURCE,
    SEA_FLOOR_SOURCES,
    seaFloorLayers,
    type SeaFloorChoice
} from "@/geo/bathymetry";
import { loadCoastline, type Coastline, type LandDetail } from "@/geo/land";
import {
    cameraDistance,
    DEFAULT_SPACE_SPEED,
    globeDiscRadius,
    SPACE_SKY,
    speedRate,
    type SpaceSpeedId,
    type SpaceView
} from "@/geo/space-scene";
import { get } from "svelte/store";
import { addToast } from "@/stores/toasts";
import { describeQuery, track } from "@/telemetry";
import { Utils } from "@/utils";
import type { Rendered } from "@/util-types";
import MapPopupContent from "@/components/MapPopupContent.svelte";
import MapGlobeControls from "./MapGlobeControls.svelte";
import {
    DEFAULT_PALETTE_ID,
    DEFAULT_SOLID_PALETTE_ID,
    getColormap,
    getRgbTable,
    loadColormaps,
    paletteIndex
} from "@/colors/palettes";
import { resolveCoordinateColumns, type CoordinatePair } from "@/geo/spatial-selection";
import { cellRadiusMeters, gridSpacing } from "@/geo/grid-spacing";
import {
    DEFAULT_OPACITY,
    DEFAULT_POINT_SCALE,
    normalisePointScale,
    pointRadius
} from "./point-style";
import { mapLibreLocale } from "@/geo/map-locale";
import { plottableColumns } from "@/plots/plot-data";
import type { MapCameraState, MapViewState } from "@/stores/stored-query";

/**
 * Decimals to group latitude and longitude by. The user sets the value on the
 * settings page. 4 = 11 m, 3 = 111 m, 2 = 1111 m, 1 = 11111 m, 0 = 111111 m.
 *
 * Read it at the point of use. A read at module load keeps the value of the
 * first page load for ever.
 */
function groupByDecimals(): number {
    return getSettings().mapGroupByDecimals;
}

/** The globe turns one time in this many seconds. */
const SECONDS_PER_TURN = 120;
/** The globe turns slower from this zoom on. */
const SLOW_SPIN_ZOOM = 3;
/** The globe stops at this zoom. A close view that moves is hard to read. */
const MAX_SPIN_ZOOM = 5;

/** The Natural Earth detail of the coastline: 50 m is about 550 kB, and sharp to a zoom of about 6. */
const COASTLINE_DETAIL: LandDetail = "50m";

/** The event data of a turn step, so `moveend` can tell it from a move of the user. */
const SPIN_EVENT = { spin: true };
/** The free space around the data after a fit, in pixels. */
const FIT_PADDING = { top: 50, bottom: 50, left: 50, right: 50 };
/** The MapLibre default maximum pitch. The flat map gets it back after the globe. */
const FLAT_MAX_PITCH = 60;

/** Drop the float noise from a value that goes into a number field. */
function roundForDisplay(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Number(value.toPrecision(6));
}

/** The rest of the mouse, in milliseconds, before deck.gl picks the point under it for the hover highlight. */
const HOVER_PICK_DELAY_MS = 120;

/** The id of the deck.gl points layer in the MapLibre style. */
const POINTS_LAYER_ID = "geoarrow-points";

export class MapViewController {
    /**
     * The map handle is reactive, and only the handle. The draw tools take it as
     * a prop, and mount before {@link init} runs. A plain field would keep them
     * on the null of the first render for ever.
     */
    private map = $state.raw<maplibregl.Map | null>(null);
    /** Non-reactive handles. */
    private overlay: MapboxOverlay | null = null;
    private hoverTimer: ReturnType<typeof setTimeout> | null = null;
    private layer: GeoArrowScatterplotLayer | null = null;
    private popup: maplibregl.Popup | null = null;
    private popupContent: Rendered = null;
    private stopBasemapTheme: (() => void) | null = null;
    /** The display table: the result grouped by latitude and longitude. */
    private table: ApacheArrow.Table | null = null;
    /** The radius in meters that covers one grid cell. Null for scattered points. */
    private gridRadius: number | null = null;
    /** The column that the current deck.gl layer paints. */
    private renderedColumn: string | undefined = undefined;
    /** The result that the colour scale was computed from. */
    private renderedDatasetKey: string | null = null;
    /** False while a draw tool is active. See {@link setPicking}. */
    private pickingEnabled = true;

    /**
     * The block that {@link viewStateFor} reports on. The page restores the view
     * of a block, and writes the view of a block back. Both must name the same
     * block. Without this id, the write of the old view could reach the new
     * block, because the two effects of the page can run in any order.
     */
    private viewBlockId: string | null = $state(null);
    /** The camera, followed with the map. Null before the first move. */
    private camera = $state.raw<MapCameraState | null>(null);
    /** A camera to apply as soon as the map exists. See {@link applyViewState}. */
    private pendingCamera: MapCameraState | null = null;
    /**
     * True after a block restored its camera. The next run then keeps that
     * camera, and does not fit the map to the data.
     */
    private hasRestoredCamera = false;

    /** True when the map shows a 3D globe. deck.gl follows the projection of the map. */
    globe = $state(false);
    /** True when the globe turns by itself. It turns only while {@link globe} is true. */
    rotate = $state(false);
    /** The opacity of the points, from 0 to 1. A lower value shows the base map under them. */
    opacity = $state(DEFAULT_OPACITY);
    /** The size factor of the points. See `pointRadius`. */
    pointScale = $state(DEFAULT_POINT_SCALE);
    /** The stars and the Milky Way behind the globe. */
    spaceStars = $state(true);
    /** The Sun and the Moon, with their markers. */
    spaceBodies = $state(true);
    /** The night side and the air over the globe. */
    daylight = $state(true);
    /** The sea floor under the points: a bathymetry source, or `off`. */
    seaFloor = $state<SeaFloorChoice>(DEFAULT_SEA_FLOOR);
    seaFloorOpacity = $state(DEFAULT_SEA_FLOOR_OPACITY);
    /** True while the sea floor dialog is open. The map control opens it, the page renders it. */
    seaFloorOpen = $state(false);
    /** The source that the map holds now, so an opacity change does not load the tiles again. */
    private shownSeaFloor: SeaFloorChoice = "off";
    /** The time of the Sun, the Moon and the stars, in epoch milliseconds. Null follows the clock. */
    spaceTime = $state<number | null>(null);
    /** True while the space dialog is open. The globe control opens it, the page renders it. */
    spaceOpen = $state(false);
    /** True while the space time runs forward. The loop lives here, so it outlives the dialog. */
    spacePlaying = $state(false);
    /** The play speed. The loop reads it on every frame, so a change applies at once. */
    spaceSpeed = $state<SpaceSpeedId>(DEFAULT_SPACE_SPEED);
    private spaceFrame = 0;
    /** True after the first style load. `setProjection` needs a style. */
    private styleReady = false;
    /** True while the user holds the mouse or a finger on the map. The globe then stops. */
    private userInteracting = false;
    /** True while {@link resetView} moves the camera. A turn step would cancel that move. */
    private resetting = false;

    /** The raw query result. */
    entry = $state.raw<DatasetEntry | null>(null);
    isLoading = $state(true);
    availableColumnNames: string[] = $state([]);
    selectedDataColumnName: string | undefined = $state(undefined);

    /**
     * The legend's min and max inputs. Null means "auto": the Legend shows the
     * field empty, and the map paints with {@link autoColorScaleMin} /
     * {@link autoColorScaleMax} instead. See {@link effectiveColorScaleMin}.
     */
    colorScaleMin: number | null = $state(null);
    colorScaleMax: number | null = $state(null);

    /**
     * The actual min and max of the selected column, recomputed by
     * {@link showDataColumn} on a column change and on a new result. This is what "auto"
     * resolves to, and what the Legend draws its strip from.
     */
    autoColorScaleMin: number = $state(0);
    autoColorScaleMax: number = $state(1);

    /** {@link colorScaleMin}, resolved to a paintable number. */
    readonly effectiveColorScaleMin = $derived(this.colorScaleMin ?? this.autoColorScaleMin);
    /** {@link colorScaleMax}, resolved to a paintable number. */
    readonly effectiveColorScaleMax = $derived(this.colorScaleMax ?? this.autoColorScaleMax);

    /** The id of the colormap that paints the points. See `colors/palettes.ts`. */
    palette: string = $state(DEFAULT_PALETTE_ID);
    paletteReverse: boolean = $state(false);

    /**
     * The colours of {@link palette}, as bytes. `getFillColor` runs once per row
     * on every redraw, so it reads this table instead of building a colour.
     *
     * It is a plain field, not a rune: the layer is rebuilt through
     * `updateTriggers`, and reactivity here would redraw the map twice.
     */
    private rgbTable: Uint8Array = getRgbTable(DEFAULT_PALETTE_ID);

    /**
     * The unique values of a text column, sorted A to Z. Null for a column on the
     * value scale. A value takes the palette position of its place in this list.
     */
    categoryValues: string[] | null = $state.raw(null);

    /** The limit on {@link categoryValues} that the selected column passed. Null while it fits. */
    categoryOverflow: number | null = $state(null);

    /** True when the selected column holds dates or times. The legend then shows dates. */
    colorScaleTemporal = $state(false);

    /** The one colour of a column above the value limit. {@link redrawColors} rebuilds it after the colormaps load. */
    private overflowColor: Uint8Array = getRgbTable(DEFAULT_SOLID_PALETTE_ID);

    /**
     * The place of each value in {@link categoryValues}. `getFillColor` runs once
     * per row, so it reads this plain map and no rune.
     */
    private categoryRank: Map<string, number> | null = null;
    /** Counts the builds of {@link categoryRank}, for the deck.gl update trigger. */
    private categoryVersion = 0;

    /**
     * The coordinate pair that the block stores, or null to detect it. See
     * {@link setCoordinateColumns}.
     */
    private storedCoordinateColumns: CoordinatePair | null = null;

    /** The resolved coordinate columns of the current query. Empty when none resolve. */
    latitudeColumnName = $state("");
    longitudeColumnName = $state("");

    readonly rowCount = $derived(this.entry?.rowCount ?? 0);
    /** The cache key of the current result. Changes with every new result. */
    readonly datasetKey = $derived(this.entry?.key ?? null);
    readonly durationMs = $derived(this.entry?.duration ?? 0);
    /** True when the query has a latitude and a longitude column to plot. */
    readonly hasCoordinates = $derived(!!this.latitudeColumnName && !!this.longitudeColumnName);

    /** The resolved pair, or null. The coordinate columns dialog starts from it. */
    readonly coordinateColumns = $derived.by<CoordinatePair | null>(() => {
        if (!this.hasCoordinates) return null;
        return { latitude: this.latitudeColumnName, longitude: this.longitudeColumnName };
    });

    /** True when a loaded result has rows but no coordinate columns resolve. */
    readonly needsCoordinateColumns = $derived(
        !!this.entry && this.entry.rowCount > 0 && !this.isLoading && !this.hasCoordinates
    );

    /**
     * The columns the user can pick as coordinates: the number columns of the
     * result. Before a result exists, every column of the query.
     */
    readonly coordinateCandidates = $derived.by(() => {
        if (!this.entry) return this.availableColumnNames;

        return plottableColumns(this.entry.table)
            .filter((column) => column.kind === "number")
            .map((column) => column.name);
    });

    /**
     * `availableColumnNames` minus latitude and longitude. A colour by position
     * tells nothing, so the picker hides them. The query still selects them for
     * the plot.
     */
    readonly dataColumnOptions = $derived.by(() => {
        if (!this.entry) return [];

        return this.availableColumnNames.filter(
            (name) => name !== this.latitudeColumnName && name !== this.longitudeColumnName
        );
    });

    /** The first of {@link dataColumnOptions} that holds numbers, for the default selection. */
    private readonly firstNumericColumnName = $derived.by(() => {
        if (!this.entry) return undefined;

        // eslint-disable-next-line svelte/prefer-svelte-reactivity
        const numericColumnNames = new Set(
            plottableColumns(this.entry.table)
                .filter((column) => column.kind === "number")
                .map((column) => column.name)
        );

        return this.dataColumnOptions.find((name) => numericColumnNames.has(name));
    });

    /**
     * The number of the newest run of this controller. The store runs one query at
     * a time, so a new run stops the run in flight. That older run rejects after
     * the newer one set the spinner, and must therefore reset nothing.
     */
    private latestRun = 0;

    constructor(
        private beginRun: (blockId: string) => number = () => 0,
        private endRun: (blockId: string, token: number) => void = () => {},
        private markRun: (blockId: string, rows: number) => void = () => {}
    ) {}

    // ---------------------------------------------------------------- map setup

    init(container: HTMLDivElement): void {
        const urls = basemapUrlsOf(getSettings());
        const map = new maplibregl.Map({
            container,
            style: basemapUrl(urls, get(resolvedTheme)),
            center: [0.45, 51.47],
            zoom: 1,
            bearing: 0,
            pitch: 0,
            locale: mapLibreLocale()
        });

        map.addControl(new NavigationControl());
        map.addControl(new GlobeControlHost(this));
        this.stopBasemapTheme = followBasemapTheme(map, urls, resolvedTheme);

        // Follow the camera, so the page can persist it. `moveend` fires one time
        // at the end of a pan, a zoom or a `fitBounds`, and not on every frame.
        // A turn step is no camera of the user, and would write the block every second.
        map.on("moveend", (event) => {
            if (!(event as { spin?: boolean }).spin) this.readCamera(map);
            this.spin();
        });
        map.once("style.load", () => {
            this.styleReady = true;
            this.applyProjection();
            // MapLibre runs this one-time listener after the `style.load` listener below.
            this.applySeaFloor(map);
            this.spin();
            void this.showCoastline(map);
        });
        // A new base map style has its own layer ids. The points go below its borders again.
        map.on("style.load", () => {
            if (this.layer) void this.showDataColumn(true, false);
            this.applySpace();
            // `keepAppLayers` keeps the sea floor; a style from scratch has none.
            if (!map.getSource(SEA_FLOOR_SOURCE)) this.shownSeaFloor = "off";
            // A theme switch: `this.map` can still be unset on the first load, so pass the map.
            this.applySeaFloor(map);
        });

        // The globe stops while the user holds it, and turns on after the release.
        const hold = () => {
            this.userInteracting = true;
            this.stopSpin();
        };
        const release = () => {
            this.userInteracting = false;
            this.spin();
        };
        map.on("mousedown", hold);
        map.on("touchstart", hold);
        map.on("mouseup", release);
        map.on("touchend", release);

        this.overlay = new MapboxOverlay({
            interleaved: true,
            layers: [],
            // deck.gl writes an inline cursor on the MapLibre canvas on every frame,
            // so CSS cannot win. A crosshair helps the user to select points.
            getCursor: () => "crosshair"
        });

        map.addControl(this.overlay);
        this.deferHoverPicks(map, this.overlay);

        this.popup = new maplibregl.Popup({
            closeButton: true,
            closeOnClick: false,
            className: "map-popup",
            maxWidth: "none"
        });

        // Publish the handle last, so a reader never sees a half built map.
        this.map = map;

        // A block may have restored its camera before the map existed.
        this.applyCamera();

        // The real palette arrives after the colormap file. Repaint then.
        loadColormaps().then(() => this.redrawColors());
    }

    destroy(): void {
        if (this.hoverTimer) clearTimeout(this.hoverTimer);
        this.pauseSpaceTime();
        this.stopBasemapTheme?.();
        this.stopBasemapTheme = null;
        this.destroyPopupContent();
        this.map?.remove();
        this.map = null;
        this.styleReady = false;
        this.overlay = null;
        this.layer = null;
    }

    /** The map instance, for the draw tools. Null before {@link init}. */
    get mapInstance(): maplibregl.Map | null {
        return this.map;
    }

    /**
     * Stop the point picking while the user draws. Without this a click on the
     * map opens the point popup instead of a vertex of the new shape.
     */
    setPicking(enabled: boolean): void {
        if (this.pickingEnabled === enabled) return;
        this.pickingEnabled = enabled;

        // A globe that turns moves the shape under the pointer.
        if (enabled) {
            this.spin();
        } else {
            this.stopSpin();
        }

        if (!this.layer) return;
        this.showDataColumn(true, false);
    }

    // --------------------------------------------------------------- view state

    /**
     * Restore the display state of a block: the painted column, the range of the
     * legend and the camera.
     *
     * Call this method at every change of block, also for a block with no stored
     * view. That block gets the defaults back, and does not keep the column of
     * the block before it.
     */
    applyViewState(blockId: string | null, view: MapViewState | null | undefined): void {
        this.viewBlockId = blockId;

        this.selectedDataColumnName = view?.dataColumn ?? undefined;
        this.colorScaleMin = view?.colorScaleMin ?? null;
        this.colorScaleMax = view?.colorScaleMax ?? null;
        // An unknown palette id is not repaired here. `getRgbTable` falls back to
        // the default for it, so an old record still paints.
        this.palette = view?.palette ?? DEFAULT_PALETTE_ID;
        this.paletteReverse = view?.paletteReverse === true;
        this.rgbTable = getRgbTable(this.palette);

        // The table and the layer belong to the block before this one.
        this.clearLayer();

        this.globe = view?.globe === true;
        this.rotate = view?.rotate === true;
        this.opacity = view?.opacity ?? DEFAULT_OPACITY;
        this.pointScale = normalisePointScale(view?.pointScale);
        this.spaceStars = view?.spaceStars ?? true;
        this.spaceBodies = view?.spaceBodies ?? true;
        this.daylight = view?.daylight ?? true;
        this.seaFloor = normaliseSeaFloor(view?.seaFloor);
        this.seaFloorOpacity = normaliseSeaFloorOpacity(view?.seaFloorOpacity);
        this.stopSpin();
        this.applyProjection();

        this.camera = view?.camera ?? null;
        this.pendingCamera = view?.camera ?? null;
        this.hasRestoredCamera = !!view?.camera;
        this.applyCamera();
    }

    /**
     * The display state of a block, for the page to persist. Returns null when
     * the map does not hold the state of that block now.
     *
     * The page reads this method from an effect, and writes the result to the
     * active block. The two effects of the page can run in any order. Without the
     * id test, a read before {@link applyViewState} would write the view of the
     * block before this one onto the new block.
     */
    viewStateFor(blockId: string | null): MapViewState | null {
        // Read every rune first. Therefore the effect of the caller depends on all
        // of them, also on a call that returns null.
        const state: MapViewState = {
            dataColumn: this.selectedDataColumnName ?? null,
            colorScaleMin: this.colorScaleMin,
            colorScaleMax: this.colorScaleMax,
            palette: this.palette,
            paletteReverse: this.paletteReverse,
            camera: this.camera,
            globe: this.globe,
            rotate: this.rotate,
            opacity: this.opacity,
            pointScale: this.pointScale,
            spaceStars: this.spaceStars,
            spaceBodies: this.spaceBodies,
            daylight: this.daylight,
            seaFloor: this.seaFloor,
            seaFloorOpacity: this.seaFloorOpacity
        };

        if (!blockId || blockId !== this.viewBlockId) return null;
        return state;
    }

    /** Copy the camera of the map into {@link camera}. */
    private readCamera(map: maplibregl.Map): void {
        const center = map.getCenter();
        this.camera = {
            center: [center.lng, center.lat],
            zoom: map.getZoom(),
            bearing: map.getBearing(),
            pitch: map.getPitch()
        };
    }

    /**
     * Move the map to {@link pendingCamera}. The method does nothing before
     * {@link init} builds the map. `init` calls it again at that moment.
     */
    private applyCamera(): void {
        const camera = this.pendingCamera;
        if (!camera || !this.map) return;
        this.pendingCamera = null;
        // A camera from the flat map can hold a tilt. See `lockOrientation`.
        if (this.globe) {
            this.map.jumpTo({ ...camera, bearing: 0, pitch: 0 });
        } else {
            this.map.jumpTo(camera);
        }
    }

    /** Give the map the projection of {@link globe}. Waits for the first style. */
    private applyProjection(): void {
        const map = this.map;
        if (!map || !this.styleReady) return;

        this.lockOrientation(map);

        const type = this.globe ? "globe" : "mercator";
        if ((map.getProjection()?.type ?? "mercator") !== type) {
            map.setProjection({ type });
            // deck.gl picks its view (map or globe) only on a style change, and `setProjection`
            // fires none. `setProps` reads the projection again, else the points stay flat.
            this.overlay?.setProps({});
        }
        this.applySpace();
    }

    /**
     * deck.gl picks on every mouse move: it draws all points again and reads a pixel back,
     * which stalls the GPU and halves the frame rate. Only the hover highlight needs that
     * pick, and a click picks by itself. So pass a move on only after the mouse rests.
     */
    /**
     * In interleaved mode deck.gl also listens to the map canvas itself, and picks on
     * each move there too. Remove that listener; `deferHoverPicks` sends the moves instead.
     * Returns false while deck.gl has no event manager yet.
     */
    private dropOwnHoverPicks(): boolean {
        // Private parts of deck.gl 9.1. Without them, keep the default.
        const deck = (
            this.overlay as unknown as {
                _deck?: {
                    _onPointerMove?: (event: unknown) => void;
                    eventManager?: {
                        off: (event: string, handler: (event: unknown) => void) => void;
                    } | null;
                };
            } | null
        )?._deck;
        if (!deck?.eventManager) return false;
        if (typeof deck._onPointerMove === "function")
            deck.eventManager.off("pointermove", deck._onPointerMove);
        return true;
    }

    private deferHoverPicks(map: maplibregl.Map, overlay: MapboxOverlay): void {
        // A private handler of `MapboxOverlay` (deck.gl 9.1). Without it, keep the default.
        const forward = (
            overlay as unknown as { _handleMouseEvent?: (event: maplibregl.MapMouseEvent) => void }
        )._handleMouseEvent;
        if (typeof forward !== "function") return;

        map.off("mousemove", forward);

        // deck.gl builds its event manager after it starts, so wait for a render. Do not
        // use the `onLoad` prop: `setProps` would replace the wrapper of `MapboxOverlay`,
        // which starts the camera sync, and every pick would use a stale camera.
        const dropOwn = () => {
            if (this.dropOwnHoverPicks()) map.off("render", dropOwn);
        };
        map.on("render", dropOwn);
        map.on("mousemove", (event) => {
            if (this.hoverTimer) clearTimeout(this.hoverTimer);
            this.hoverTimer = setTimeout(() => {
                this.hoverTimer = null;
                forward(event);
            }, HOVER_PICK_DELAY_MS);
        });
        // A move just before the mouse leaves must not highlight a point after it left.
        map.on("mouseout", () => {
            if (this.hoverTimer) clearTimeout(this.hoverTimer);
            this.hoverTimer = null;
        });
    }

    /**
     * Show {@link seaFloor} at {@link seaFloorOpacity}. A new source replaces the layers;
     * an opacity change only updates the paint. The layers go under the points and the borders.
     */
    applySeaFloor(map: maplibregl.Map | null = this.map): void {
        if (!map || !this.styleReady) return;

        const choice = this.seaFloor;
        const opacity = this.seaFloorOpacity;
        if (choice !== this.shownSeaFloor) {
            this.removeSeaFloor(map);
            this.shownSeaFloor = choice;
            if (choice === "off") return;

            map.addSource(SEA_FLOOR_SOURCE, SEA_FLOOR_SOURCES[choice]);
            const layers = map.getStyle().layers;
            // Under the points, or where the points go when they are not there yet.
            let beforeId = pointsBeforeLayerId(layers);
            if (layers.some((layer) => layer.id === POINTS_LAYER_ID)) beforeId = POINTS_LAYER_ID;
            for (const layer of seaFloorLayers(choice, opacity)) map.addLayer(layer, beforeId);
            return;
        }

        if (choice === "off") return;
        if (choice !== "terrain") {
            map.setPaintProperty(`${SEA_FLOOR_PREFIX}-picture`, "raster-opacity", opacity);
            return;
        }
        map.setPaintProperty(`${SEA_FLOOR_PREFIX}-colour`, "color-relief-opacity", opacity);
        for (const [name, value] of Object.entries(hillshadePaint(opacity))) {
            map.setPaintProperty(`${SEA_FLOOR_PREFIX}-shade`, name, value);
        }
    }

    private removeSeaFloor(map: maplibregl.Map): void {
        for (const layer of map.getStyle().layers) {
            if (layer.id.startsWith(SEA_FLOOR_PREFIX)) map.removeLayer(layer.id);
        }
        if (map.getSource(SEA_FLOOR_SOURCE)) map.removeSource(SEA_FLOOR_SOURCE);
    }

    /** Sets the time of the space scene. Null goes back to the current time. */
    setSpaceTime(time: number | null): void {
        this.spaceTime = time;
        // The clock moves by itself, so a play has nothing to do.
        if (time === null) this.pauseSpaceTime();
    }

    /** Runs the space time forward at {@link spaceSpeed}, from the shown time. */
    playSpaceTime(): void {
        if (this.spacePlaying) return;
        this.spacePlaying = true;
        let last = performance.now();
        const step = (now: number) => {
            if (!this.spacePlaying) return;
            // A drag of the slider or a new date moves `spaceTime`; the play goes on from there.
            this.spaceTime =
                (this.spaceTime ?? Date.now()) + (now - last) * speedRate(this.spaceSpeed);
            last = now;
            this.spaceFrame = requestAnimationFrame(step);
        };
        this.spaceFrame = requestAnimationFrame(step);
    }

    pauseSpaceTime(): void {
        this.spacePlaying = false;
        cancelAnimationFrame(this.spaceFrame);
    }

    /**
     * The camera and the globe on the screen, for the space behind the globe.
     * The centre is right for a camera with no pitch. A pitch moves the globe
     * a little, and the glow is soft enough to hide that.
     */
    spaceView(): SpaceView | null {
        const map = this.map;
        if (!map) return null;
        const { lng, lat } = map.getCenter();
        const canvas = map.getCanvas();
        const transform = map.transform;
        return {
            lng,
            lat,
            bearing: map.getBearing(),
            distance: cameraDistance(transform.worldSize, lat, transform.cameraToCenterDistance),
            x: canvas.clientWidth / 2,
            y: canvas.clientHeight / 2,
            radius: globeDiscRadius(transform.worldSize, lat, transform.cameraToCenterDistance),
            time: this.spaceTime
        };
    }

    /**
     * Fly the camera to a map centre, north up, with no pitch: the space backdrop
     * expects that camera. The turn stops, or it moves the body out of view again.
     */
    lookAt(centre: { lng: number; lat: number }): void {
        this.setRotate(false);
        this.map?.flyTo({ center: [centre.lng, centre.lat], bearing: 0, pitch: 0, duration: 2500 });
    }

    /** Turn off the MapLibre atmosphere. A new style has its own sky, so every `style.load` calls this again. */
    private applySpace(): void {
        const map = this.map;
        if (!map || !this.styleReady || !this.globe) return;
        map.setSky(SPACE_SKY);
    }

    /**
     * The deck.gl globe viewport ignores pitch and bearing, so a tilted or turned
     * globe would draw the points off the map. The globe keeps north up and no tilt.
     */
    private lockOrientation(map: maplibregl.Map): void {
        // A drag on the compass rotates and tilts the map, also with the handlers off.
        const compass = map
            .getContainer()
            .querySelector<HTMLButtonElement>(".maplibregl-ctrl-compass");
        if (compass) compass.disabled = this.globe;

        if (this.globe) {
            map.setMaxPitch(0);
            map.dragRotate.disable();
            map.touchZoomRotate.disableRotation();
            map.keyboard.disableRotation();
            if (map.getBearing() !== 0 || map.getPitch() !== 0)
                map.jumpTo({ bearing: 0, pitch: 0 });
            return;
        }

        map.setMaxPitch(FLAT_MAX_PITCH);
        map.dragRotate.enable();
        map.touchZoomRotate.enableRotation();
        map.keyboard.enableRotation();
    }

    /**
     * Draw the coastline above the points. The style keeps the layers on a theme
     * switch, because their ids carry an app prefix (`keepAppLayers`).
     */
    private async showCoastline(map: maplibregl.Map): Promise<void> {
        let coastline: Coastline;
        try {
            coastline = await loadCoastline(COASTLINE_DETAIL);
        } catch (error) {
            addToast({
                type: "warning",
                key: "map.toast.coastlineFailed",
                message: (error as Error).message
            });
            return;
        }

        if (this.map !== map || map.getSource(COASTLINE_SOURCE)) return;

        // A canvas cannot read a CSS variable, so the colours resolve here.
        const tokens = getComputedStyle(document.documentElement);
        const line = tokens.getPropertyValue("--map-coastline").trim();
        const casing = tokens.getPropertyValue("--map-coastline-casing").trim();

        map.addSource(COASTLINE_SOURCE, {
            type: "geojson",
            data: {
                type: "Feature",
                properties: {},
                geometry: { type: "MultiLineString", coordinates: coastline }
            }
        });

        const beforeId = coastlineBeforeLayerId(map.getStyle().layers);
        map.addLayer(
            {
                id: `${COASTLINE_SOURCE}-casing`,
                type: "line",
                source: COASTLINE_SOURCE,
                paint: { "line-color": casing, "line-width": 2, "line-opacity": 0.3 }
            },
            beforeId
        );
        map.addLayer(
            {
                id: `${COASTLINE_SOURCE}-line`,
                type: "line",
                source: COASTLINE_SOURCE,
                paint: { "line-color": line, "line-width": 0.8, "line-opacity": 0.6 }
            },
            beforeId
        );
    }

    /** Show the 3D globe or the flat map. */
    setGlobe(globe: boolean): void {
        this.globe = globe;
        if (!globe) this.pauseSpaceTime();
        this.applyProjection();
        if (globe) {
            this.spin();
        } else {
            this.stopSpin();
        }
    }

    /** Turn the globe by itself, or stop it. */
    setRotate(rotate: boolean): void {
        this.rotate = rotate;
        if (rotate) {
            this.spin();
        } else {
            this.stopSpin();
        }
    }

    /**
     * Turn the globe one step to the east. The `moveend` of the step calls this
     * method again, so the globe keeps turning until a condition below fails.
     */
    private spin(): void {
        const map = this.map;
        // Another move of the camera goes first. Its `moveend` turns the globe on again.
        if (!map || !this.styleReady || map.isMoving()) return;
        if (!this.globe || !this.rotate || this.userInteracting || !this.pickingEnabled) return;
        if (this.resetting) return;

        const zoom = map.getZoom();
        if (zoom >= MAX_SPIN_ZOOM) return;

        let degrees = 360 / SECONDS_PER_TURN;
        if (zoom > SLOW_SPIN_ZOOM) {
            degrees *= (MAX_SPIN_ZOOM - zoom) / (MAX_SPIN_ZOOM - SLOW_SPIN_ZOOM);
        }

        const center = map.getCenter();
        center.lng -= degrees;
        map.easeTo({ center, duration: 1000, easing: (t) => t }, SPIN_EVENT);
    }

    /** Stop a turn step. A move of the user stops it too. */
    private stopSpin(): void {
        this.map?.stop();
    }

    // -------------------------------------------------------------- query cycle

    /**
     * Run a query and show it. `keepCamera` is true for a re-run of the same
     * block, for example after the user applied an area filter. The camera then
     * stays where the user left it.
     */
    /**
     * Reports one map view. The call comes after the render, so `renderMs` holds
     * the time that the map itself took: the coordinate groups and the geometry build.
     */
    private reportVisualise(query: RunQuery, node: BeaconNode, readyAt: number): void {
        track("query.visualise", {
            nodeHost: node.url,
            rowCount: this.entry?.rowCount,
            queryId: this.entry?.queryId,
            props: {
                ...describeQuery(query),
                kind: "map",
                tier: this.entry?.stats?.tier,
                renderMs: Math.round(performance.now() - readyAt)
            }
        });
    }

    async runAndShowQuery(
        query: RunQuery,
        node: BeaconNode,
        blockId: string,
        keepCamera: boolean,
        coordinateColumns: CoordinatePair | null
    ): Promise<void> {
        this.isLoading = true;
        const token = this.beginRun(blockId);
        this.latestRun = token;

        try {
            this.storedCoordinateColumns = coordinateColumns;
            this.deriveColumnNames(query, this.entry);

            this.entry = await queryStore.ensure(query, node, blockId);
            this.deriveColumnNames(query, this.entry);
            this.markRun(blockId, this.entry.rowCount);

            const readyAt = performance.now();

            if (this.entry.rowCount === 0) {
                this.isLoading = false;
                this.reportVisualise(query, node, readyAt);
                addToast({ type: "info", key: "visualisation.toast.noData" });
                return;
            }

            await this.prepareTable(keepCamera);
            this.reportVisualise(query, node, readyAt);
        } catch (error) {
            this.endRun(blockId, token);
            if (this.latestRun === token) this.isLoading = false;

            // The app runs one query at a time. A newer run stopped this one. The
            // user asked for that, so it is no error.
            if (isAbortError(error)) return;

            console.error("Failed to execute query:", error);
            addToast({
                type: "error",
                key: "visualisation.toast.queryFailed",
                message: (error as Error).message
            });
        }
    }

    /**
     * Show the cached result of a query at once, before the run starts. The map
     * stays empty when the cache has no result for this key.
     */
    showQueryFromCache(datasetKey: string | null): void {
        this.entry = queryStore.peekByKey(datasetKey) ?? null;
    }

    /** Remove the current result from the map. */
    clearQueryResult(): void {
        this.entry = null;
        this.clearLayer();
        this.isLoading = false;
    }

    /** The columns of the query. SQL names its columns only in the result, so they wait for `entry`. */
    private deriveColumnNames(query: RunQuery, entry: DatasetEntry | null): void {
        if (isSqlRunQuery(query)) {
            this.availableColumnNames = entry?.table.schema.fields.map((field) => field.name) ?? [];
        } else {
            this.availableColumnNames = query.query_parameters.map((param: QuerySelect) => {
                return param.alias ?? param.column;
            });
        }

        this.resolveColumns();
    }

    /**
     * Resolve the coordinate columns from the stored pair and the query. Returns
     * true when the resolved pair changed.
     */
    private resolveColumns(): boolean {
        const pair = resolveCoordinateColumns(
            this.storedCoordinateColumns,
            this.availableColumnNames
        );
        const latitude = pair?.latitude ?? "";
        const longitude = pair?.longitude ?? "";

        if (latitude === this.latitudeColumnName && longitude === this.longitudeColumnName) {
            return false;
        }

        this.latitudeColumnName = latitude;
        this.longitudeColumnName = longitude;
        return true;
    }

    /**
     * Follow the stored coordinate pair of the block. A new pair redraws the
     * current result with no new fetch. A run in flight picks the pair up itself.
     */
    setCoordinateColumns(pair: CoordinatePair | null): void {
        const hadCoordinates = this.hasCoordinates;
        this.storedCoordinateColumns = pair;

        if (!this.resolveColumns()) return;
        if (!this.entry || this.isLoading || this.entry.rowCount === 0) return;

        // A map that showed no points fits the camera to the new ones.
        void this.prepareTable(hadCoordinates);
    }

    /** Remove the points from the map. */
    private clearLayer(): void {
        this.table = null;
        this.gridRadius = null;
        this.layer = null;
        this.renderedColumn = undefined;
        this.overlay?.setProps({ layers: [] });
    }

    private async prepareTable(keepCamera: boolean): Promise<void> {
        const entry = this.entry;
        if (!entry) {
            addToast({ type: "error", key: "table.toast.noData" });
            return;
        }

        // The page asks the user for the pair. The result stays loaded.
        if (!this.hasCoordinates) {
            this.clearLayer();
            this.isLoading = false;
            return;
        }

        let table: ApacheArrow.Table;
        try {
            table = await queryStore.mapTable(
                entry,
                this.latitudeColumnName,
                this.longitudeColumnName,
                groupByDecimals()
            );
        } catch (error) {
            // A newer run or a block switch owns the map now.
            if (this.entry !== entry) return;
            this.clearLayer();
            this.isLoading = false;
            addToast({
                type: "error",
                key: "map.toast.groupFailed",
                message: (error as Error).message
            });
            return;
        }

        if (this.entry !== entry) return;
        this.table = table;
        this.gridRadius = this.gridRadiusOf(table);
        this.isLoading = false;

        if (table.numRows === 0 && entry.rowCount > 0) {
            addToast({ type: "warning", key: "map.toast.noCoordinates" });
        }

        // A block with a stored camera keeps it. Only a block with no stored
        // camera gets a map that fits the data.
        const fitCamera = !keepCamera && !this.hasRestoredCamera;
        this.hasRestoredCamera = false;

        // Keep the column that the user picked, if the new result still has it.
        // The user must not choose it again after every filter change.
        if (
            this.selectedDataColumnName &&
            this.dataColumnOptions.includes(this.selectedDataColumnName)
        ) {
            await this.showDataColumn(true, fitCamera);
            return;
        }

        // No valid selection: pick the first numeric column, so the legend has a
        // range to show at once. A text column can colour a point too, but only
        // by its A to Z place.
        this.renderedColumn = undefined;
        this.selectedDataColumnName = this.firstNumericColumnName ?? this.dataColumnOptions[0];

        if (this.selectedDataColumnName) {
            if (this.firstNumericColumnName) {
                addToast({ type: "info", key: "map.toast.pickDataColumn" });
            }
            await this.showDataColumn(true, fitCamera);
        } else {
            addToast({ type: "warning", key: "map.toast.noDataColumn" });
        }
    }

    /**
     * Count the rows of the current result inside a drawn area.
     *
     * The count comes from `entry.table`, the full result, not from the display
     * table. The display table holds one row per grouped coordinate, so it would
     * report fewer features than the filter selects.
     *
     * Returns null when no result is loaded. The work runs in the Arrow worker.
     */
    async countFeaturesInRing(ring: [number, number][]): Promise<number | null> {
        if (!this.entry || ring.length < 4) return null;

        return queryStore.countInRing(
            this.entry,
            ring,
            this.latitudeColumnName,
            this.longitudeColumnName
        );
    }

    // ------------------------------------------------------------ deck.gl layer

    /**
     * Paint the selected data column. The method does nothing when the column did
     * not change, unless `force` is true.
     */
    async showDataColumn(force = false, fitCamera = true): Promise<void> {
        if (!this.selectedDataColumnName || !this.table) return;

        const columnChanged = this.selectedDataColumnName !== this.renderedColumn;
        if (!columnChanged && !force) return;
        this.renderedColumn = this.selectedDataColumnName;

        // A new column has its own range. Clear any custom bounds, so the legend
        // inputs go back to "auto".
        if (columnChanged) {
            this.colorScaleMin = null;
            this.colorScaleMax = null;
        }

        // A new result can hold new text values, which need a place on the palette.
        const datasetKey = this.entry?.key ?? null;
        if (columnChanged || datasetKey !== this.renderedDatasetKey) {
            this.renderedDatasetKey = datasetKey;
            // A newer call replaced this one, and builds the layer itself.
            if (!(await this.refreshAutoColorScale(columnChanged))) return;
        }

        this.isLoading = true;

        this.layer = this.createLayer();
        this.overlay?.setProps({ layers: [this.layer] });

        if (fitCamera) {
            this.fitToData();
        }

        this.isLoading = false;
    }

    fitToData(): void {
        if (!this.map || !this.table) return;
        this.map.fitBounds(this.dataBounds(this.table), { padding: FIT_PADDING });
    }

    /** Move the camera back to the data, north up and with no tilt. */
    resetView(): void {
        const map = this.map;
        if (!map || !this.table) return;

        // `fitBounds` stops a turn step first, and that `moveend` would start the next step.
        this.resetting = true;
        map.fitBounds(this.dataBounds(this.table), {
            padding: FIT_PADDING,
            bearing: 0,
            pitch: 0
        });
        map.once("moveend", () => {
            this.resetting = false;
            this.spin();
        });
    }

    private dataBounds(table: ApacheArrow.Table) {
        return ApacheArrowUtils.getTableGeometryBounds(
            table,
            this.latitudeColumnName,
            this.longitudeColumnName
        );
    }

    /**
     * Recompute the colour scale of the selected column: the A to Z values of a
     * text column, or {@link autoColorScaleMin} / {@link autoColorScaleMax} of a
     * column on the value scale. Runs on a column change and on a new result.
     * A value the user typed does not need this, since {@link effectiveColorScaleMin}
     * only falls back to it while the field is empty.
     *
     * Returns false when a newer column or result replaced this one during the work.
     */
    private async refreshAutoColorScale(columnChanged: boolean): Promise<boolean> {
        const entry = this.entry;
        const column = this.selectedDataColumnName;
        if (!entry || !column) return false;

        const kind = valueScaleKind(entry.table, column);

        if (!kind) {
            const max = getSettings().mapMaxColorValues;
            const { values, truncated } = await queryStore.textValues(entry, column, max);
            if (entry !== this.entry || column !== this.selectedDataColumnName) return false;

            this.colorScaleTemporal = false;
            this.categoryVersion++;

            if (truncated) {
                this.categoryRank = null;
                this.categoryValues = null;
                this.categoryOverflow = max;
                if (columnChanged) {
                    addToast({
                        type: "info",
                        key: "map.toast.tooManyValues",
                        values: { count: max }
                    });
                }
                return true;
            }

            // eslint-disable-next-line svelte/prefer-svelte-reactivity
            this.categoryRank = new Map(values.map((value, index) => [value.toLowerCase(), index]));
            this.categoryValues = values;
            this.categoryOverflow = null;
            return true;
        }

        const minMax = await queryStore.minMax(entry, column);
        if (entry !== this.entry || column !== this.selectedDataColumnName) return false;

        this.categoryRank = null;
        this.categoryVersion++;
        this.categoryValues = null;
        this.categoryOverflow = null;
        this.colorScaleTemporal = kind === "timestamp";

        // Round the range for the legend inputs. A float column gives values like
        // 27.856000900268555, which fills the field and tells the user nothing.
        // Six digits keep every range this app shows apart. Epoch milliseconds
        // need all their digits, else a range of hours becomes one value.
        if (this.colorScaleTemporal) {
            this.autoColorScaleMin = Number.isFinite(minMax.min) ? minMax.min : 0;
            this.autoColorScaleMax = Number.isFinite(minMax.max) ? minMax.max : 0;
        } else {
            this.autoColorScaleMin = roundForDisplay(minMax.min);
            this.autoColorScaleMax = roundForDisplay(minMax.max);
        }
        return true;
    }

    /** The cell radius of a table on a regular grid. See {@link gridRadius}. */
    private gridRadiusOf(table: ApacheArrow.Table): number | null {
        const latitudes = table.getChild(this.latitudeColumnName);
        const longitudes = table.getChild(this.longitudeColumnName);
        if (!latitudes || !longitudes) return null;

        const spacing = gridSpacing(latitudes, longitudes);
        if (!spacing) return null;
        return cellRadiusMeters(spacing);
    }

    /** A grid cell is opaque, so the cells join into one field without overlap marks. */
    private get pointAlpha(): number {
        if (this.gridRadius === null) return 192;
        return 255;
    }

    private createLayer() {
        if (!this.table) {
            throw new Error("Table is not loaded");
        }

        const { radius, radiusMinPixels, radiusMaxPixels } = pointRadius(
            this.gridRadius,
            this.pointScale
        );

        let beforeId: string | undefined = undefined;
        if (this.map && this.styleReady) beforeId = pointsBeforeLayerId(this.map.getStyle().layers);

        return new GeoArrowScatterplotLayer({
            id: POINTS_LAYER_ID,
            data: this.table,
            // MapboxOverlay reads it. The layer goes below the borders of the base map.
            beforeId,
            opacity: this.opacity,
            radiusMinPixels,
            radiusUnits: "meters",
            getFillColor: (d) => this.getFillColor(d),
            onClick: (info) => this.onPointClick(info),
            getRadius: radius,
            radiusMaxPixels,
            pickable: this.pickingEnabled,
            autoHighlight: this.pickingEnabled,
            highlightColor: [255, 255, 0, 128],
            // The globe mesh hides parts of a point on its surface. Culling hides the far side instead.
            parameters: { depthCompare: "always", cullMode: "back" },
            updateTriggers: {
                getFillColor: [
                    this.palette,
                    this.paletteReverse,
                    this.effectiveColorScaleMin,
                    this.effectiveColorScaleMax,
                    this.selectedDataColumnName,
                    this.categoryVersion,
                    this.categoryOverflow,
                    this.gridRadius
                ],
                getRadius: [this.pointScale, this.gridRadius]
            }
        });
    }

    /**
     * Redraw after the Legend changed the palette or the range.
     *
     * The colour table is rebuilt here, and not inside `getFillColor`, so the
     * lookup per row stays a plain array read.
     */
    redrawColors(): void {
        this.rgbTable = getRgbTable(this.palette);
        this.overflowColor = getRgbTable(DEFAULT_SOLID_PALETTE_ID);

        if (!this.layer) return;
        this.layer.setNeedsRedraw();
        this.showDataColumn(true, false);
    }

    private getFillColor(d: {
        data: { data: { get: (index: number) => Record<string, unknown> | null } };
        index: number;
    }): [number, number, number, number] {
        const row = d.data.data.get(d.index);
        if (!row) return [0, 0, 0, 0];

        const value = row[this.selectedDataColumnName!];
        // A missing value hides the point, for a numeric column and a text one alike.
        if (value === null || value === undefined || (typeof value === "number" && isNaN(value))) {
            return [0, 0, 0, 0];
        }

        // A solid palette paints every present value the same colour.
        if (getColormap(this.palette).solid) {
            return [this.rgbTable[0], this.rgbTable[1], this.rgbTable[2], this.pointAlpha];
        }

        // A text column above the value limit gets one colour.
        if (this.categoryOverflow !== null) {
            return [
                this.overflowColor[0],
                this.overflowColor[1],
                this.overflowColor[2],
                this.pointAlpha
            ];
        }

        // A text value takes the palette position of its A to Z place. Case does not count.
        if (this.categoryRank) {
            const rank = this.categoryRank.get(String(value).toLowerCase());
            if (rank === undefined) return [0, 0, 0, 0];

            const last = this.categoryRank.size - 1;
            const offset = paletteIndex(rank, 0, last, this.paletteReverse) * 3;
            return [
                this.rgbTable[offset],
                this.rgbTable[offset + 1],
                this.rgbTable[offset + 2],
                this.pointAlpha
            ];
        }

        const scaled = scaleValue(value);
        if (scaled === null) return [0, 0, 0, 0];

        const offset =
            paletteIndex(
                scaled,
                this.effectiveColorScaleMin,
                this.effectiveColorScaleMax,
                this.paletteReverse
            ) * 3;

        return [
            this.rgbTable[offset],
            this.rgbTable[offset + 1],
            this.rgbTable[offset + 2],
            this.pointAlpha
        ];
    }

    // -------------------------------------------------------------------- popup

    private onPointClick(info: {
        object?: { toArray: () => unknown[] };
        coordinate?: number[];
    }): void {
        if (!this.entry || !this.popup || !this.map || !info.object || !info.coordinate) return;

        this.destroyPopupContent();
        this.popup.remove();

        this.popupContent = Utils.renderComponent(MapPopupContent, {
            rowData: info.object.toArray(),
            entry: this.entry,
            latitudeColumnName: this.latitudeColumnName,
            longitudeColumnName: this.longitudeColumnName,
            groupByDecimals: groupByDecimals()
        });

        this.popup.setDOMContent(this.popupContent.element);
        this.popup.setLngLat(info.coordinate as [number, number]);
        this.popup.addTo(this.map);

        this.popup.off("close", this.destroyPopupContent);
        this.popup.on("close", this.destroyPopupContent);
    }

    private destroyPopupContent = (): void => {
        if (!this.popupContent) return;
        unmount(this.popupContent.handle);
        this.popupContent = null;
    };
}

/** The MapLibre control that holds {@link MapGlobeControls}: the globe button and the play/pause button. */
class GlobeControlHost implements maplibregl.IControl {
    private rendered: Rendered | null = null;

    constructor(private controller: MapViewController) {}

    onAdd(): HTMLElement {
        this.rendered = Utils.renderComponent(MapGlobeControls, { controller: this.controller });
        this.rendered.element.className = "maplibregl-ctrl maplibregl-ctrl-group";
        return this.rendered.element;
    }

    onRemove(): void {
        if (!this.rendered) return;
        unmount(this.rendered.handle);
        this.rendered.element.remove();
        this.rendered = null;
    }
}

/**
 * How a column reads on the value scale: "number", "timestamp", or null for a
 * text column. A date or time column takes the value scale, because a result
 * can hold one unique time per row.
 */
function valueScaleKind(table: ApacheArrow.Table, column: string): "number" | "timestamp" | null {
    const plotColumn = plottableColumns(table).find((candidate) => candidate.name === column);
    if (plotColumn) return plotColumn.kind;

    switch (table.schema.fields.find((field) => field.name === column)?.type.typeId) {
        case ApacheArrow.Type.Time:
        case ApacheArrow.Type.Duration:
            return "number";
        default:
            return null;
    }
}

/** A cell as a number for the value scale. A 64-bit time arrives as a bigint. */
function scaleValue(value: unknown): number | null {
    if (typeof value === "number") return value;
    if (typeof value === "bigint") return Number(value);
    if (value instanceof Date) return value.getTime();
    return null;
}
