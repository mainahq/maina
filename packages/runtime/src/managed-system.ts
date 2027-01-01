/**
 * The org's managed policy on this machine (#592, #636): the bundle held in
 * the Link directory, for everything that loads a policy, so the gate, `maina
 * run`, `maina decide` and the MCP server all decide by the same one.
 */

import { processEnv } from "@mainahq/cli/src/env";
import type { ManagedLayer, PolicyError, Result } from "@mainahq/core";
import { nodeLinkCrypto } from "./link/keys";
import { managedLayerReader } from "./link/policy-sync";
import { fileLinkStore, linkDir } from "./link/store";

/** The held bundle now; `undefined` on a machine that holds none. */
export type ManagedReader = () => Result<
	ManagedLayer | undefined,
	readonly PolicyError[]
>;

/** The held bundle under the Link directory for `home` (`MAINA_LINK_DIR` wins). */
export function systemManagedLayer(home: string): ManagedReader {
	return managedLayerReader({
		store: fileLinkStore(linkDir(processEnv, home)),
		crypto: nodeLinkCrypto,
		clock: () => new Date(),
	});
}
