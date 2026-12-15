import type { BuilderHost, StudioHost } from "../host-api";
import type { MetadataCache } from "../metadata-cache";
import type { AssistantPermissions, ToolEntry } from "../tool-contract";
import { availableTools } from "../tool-runner";
import { builderTools, queryReadTools } from "./builder";
import { columnValuesTools, metadataTools } from "./metadata";
import { nodeTools } from "./nodes";
import { previewTools } from "./preview";
import { sqlReadTools, sqlTools } from "./sql";
import { viewTools } from "./views";

/** The tools of one turn: metadata always, query reads on every page, writes only on the workbench. */
export function toolsForPage(
    host: StudioHost,
    builder: BuilderHost,
    cache: MetadataCache,
    permissions: AssistantPermissions
): ToolEntry[] {
    const tools = [
        ...metadataTools(host, cache),
        ...nodeTools(host),
        ...columnValuesTools(host, cache)
    ];
    if (builder.page()) {
        tools.push(
            ...viewTools(builder, cache),
            ...queryReadTools(builder),
            ...sqlReadTools(builder)
        );
    }
    if (builder.page() === "workbench") {
        tools.push(
            ...builderTools(host, builder, cache),
            ...sqlTools(host, builder),
            ...previewTools(builder)
        );
    }
    return availableTools(tools, permissions);
}
