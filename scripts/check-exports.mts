// NodeNext must resolve both declaration graphs through public exports.
import { createSimulationSession, SessionReconciler, SessionReplayRecorder, createStateCodec } from 'ryuis-gamecore/core';
import { WorldSerializer, applyPatchToCheckpoint } from 'ryuis-gamecore/serialization';
import { captureRenderSnapshot3D, sampleRenderFrame3D } from 'ryuis-gamecore/spatial';
import { StatsComponent } from 'ryuis-gamecore/combat';
import { DataManager } from 'ryuis-gamecore/data';
import { BehaviorTreeRunner, BehaviorTreeMemory } from 'ryuis-gamecore/ai';
import { AuthoritativeRoom, ClientSessionAgent, SimulatedNetworkLink } from 'ryuis-gamecore/net';
import { useWorld } from 'ryuis-gamecore/react';
import { SimulationSession } from 'ryuis-gamecore';

type Actions = { move: { x: number } };
const session: SimulationSession<Actions> = createSimulationSession<Actions>({
  seed: 1, clock: { mode: 'turn' }, serializer: new WorldSerializer(),
});
session.world.createEntity().add(new StatsComponent());
session.submit({ actor: 'a', tick: 1, seq: 1, type: 'move', payload: { x: 2 } });
// @ts-expect-error the action key constrains the payload
session.submit({ actor: 'a', tick: 1, seq: 2, type: 'move', payload: { x: 'bad' } });
sampleRenderFrame3D(undefined, captureRenderSnapshot3D(session, 'test', () => undefined), 1);
const btMem = new BehaviorTreeMemory();
const netLink = new SimulatedNetworkLink({ seed: 'types' });
void [DataManager, BehaviorTreeRunner, useWorld, SessionReconciler, SessionReplayRecorder, createStateCodec, applyPatchToCheckpoint, btMem, AuthoritativeRoom, ClientSessionAgent, netLink];

type Cjs0 = typeof import("ryuis-gamecore", { with: { "resolution-mode": "require" } });
type Cjs1 = typeof import("ryuis-gamecore/core", { with: { "resolution-mode": "require" } });
type Cjs2 = typeof import("ryuis-gamecore/serialization", { with: { "resolution-mode": "require" } });
type Cjs3 = typeof import("ryuis-gamecore/spatial", { with: { "resolution-mode": "require" } });
type Cjs4 = typeof import("ryuis-gamecore/combat", { with: { "resolution-mode": "require" } });
type Cjs5 = typeof import("ryuis-gamecore/data", { with: { "resolution-mode": "require" } });
type Cjs6 = typeof import("ryuis-gamecore/ai", { with: { "resolution-mode": "require" } });
type Cjs7 = typeof import("ryuis-gamecore/react", { with: { "resolution-mode": "require" } });
type Cjs8 = typeof import("ryuis-gamecore/net", { with: { "resolution-mode": "require" } });
declare const net: Cjs8;
void net.AuthoritativeRoom;
declare const core: Cjs1;
declare const spatial: Cjs3;
declare const serialization: Cjs2;
const makeCjs: Cjs0['createSimulationSession'] = core.createSimulationSession;
const replica = makeCjs({ seed: 1, clock: { mode: 'turn' }, serializer: new serialization.WorldSerializer() });
spatial.captureRenderSnapshot3D(replica, 'demo', () => undefined);
