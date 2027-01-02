// Example 04: Live authoritative multiplayer room + 2 predicting clients + simulated lossy network.
import {
  createSimulationSession,
  AuthoritativeRoom,
  ClientSessionAgent,
  SimulatedNetworkLink,
  PositionComponent,
  StatsComponent,
  SpatialGridSystem,
} from 'ryuis-gamecore';

function createWorldSession(seed) {
  const grid = new SpatialGridSystem({ gridOptions: { cellSize: 2 } });
  const session = createSimulationSession({
    seed,
    clock: { mode: 'turn' },
    incrementalHashing: true,
    hashBucketSize: 8,
    systems: [
      {
        system: grid,
        spec: {
          id: 'grid',
          phase: 'index',
          requires: [],
          after: [],
          reads: ['pos'],
          writes: ['grid'],
          state: 'derived',
        },
      },
    ],
    commands: {
      move: {
        handler: (p, ctx) => {
          const id = ctx.actor === 'playerA' ? 0 : 1;
          ctx.edit(id, PositionComponent, (pos) => {
            pos.x = Math.max(0, Math.min(7, pos.x + p.dx));
            pos.y = 0;
          });
          ctx.emitFact('move', { actor: ctx.actor, dx: p.dx });
        },
      },
      strike: {
        handler: (p, ctx) => {
          const targetId = ctx.actor === 'playerA' ? 1 : 0;
          ctx.edit(targetId, StatsComponent, (s) => {
            s.hp = Math.max(0, s.hp - p.dmg);
          });
          ctx.emitFact('strike', { from: ctx.actor, dmg: p.dmg });
        },
      },
    },
  });
  return session;
}

export function makeNetSync(options = {}) {
  const link = new SimulatedNetworkLink({
    seed: options.netSeed ?? 'net-sync-lab-1',
    latencyMs: options.latencyMs ?? 0,
    jitterMs: options.jitterMs ?? 0,
    dropRate: options.dropRate ?? 0,
    duplicateRate: options.duplicateRate ?? 0,
    reorderRate: options.reorderRate ?? 0,
    wireEncode: true,
  });

  const serverSession = createWorldSession('netsync-seed-14');
  serverSession.world.createEntity('playerA').add(new PositionComponent(1, 0)).add(new StatsComponent({ hp: 100, maxHp: 100 }));
  serverSession.world.createEntity('playerB').add(new PositionComponent(6, 0)).add(new StatsComponent({ hp: 100, maxHp: 100 }));

  const room = new AuthoritativeRoom({
    sessionId: 'net-lab',
    session: serverSession,
    transport: link.serverTransport,
    recordReplay: true,
  });

  const clientASession = createWorldSession('netsync-seed-14');
  const clientBSession = createWorldSession('netsync-seed-14');

  const factsA = [];
  const factsB = [];
  const agentA = new ClientSessionAgent({
    clientId: 'cA',
    actor: 'playerA',
    session: clientASession,
    transport: link.createClientTransport('cA'),
    expectedSessionId: 'net-lab',
    onConfirmedFacts: (facts) => factsA.push(...facts),
  });
  const agentB = new ClientSessionAgent({
    clientId: 'cB',
    actor: 'playerB',
    session: clientBSession,
    transport: link.createClientTransport('cB'),
    expectedSessionId: 'net-lab',
    onConfirmedFacts: (facts) => factsB.push(...facts),
  });

  let log = ['AuthoritativeRoom ready · wireEncode enabled.'];
  const add = (s) => { log = [...log, s].slice(-8); };

  agentA.connect();
  agentB.connect();
  link.flushAll();
  add('Peers cA & cB joined and synced initial checkpoint (T0).');

  function actA(dx = 1) {
    const res = agentA.sendInput('move', { dx });
    add(res.ok ? `cA predicted move dx=${dx} (T${res.value.tick}).` : `cA rejected: ${res.code}`);
    return inspect();
  }

  function actB(dx = -1) {
    const res = agentB.sendInput('move', { dx });
    add(res.ok ? `cB predicted move dx=${dx} (T${res.value.tick}).` : `cB rejected: ${res.code}`);
    return inspect();
  }

  function strikeA(dmg = 15) {
    const res = agentA.sendInput('strike', { dmg });
    add(res.ok ? `cA predicted strike dmg=${dmg} (T${res.value.tick}).` : `cA rejected: ${res.code}`);
    return inspect();
  }

  function setNetwork(cond) {
    link.setCondition(cond);
    const c = link.getCondition();
    add(`Network: lat=${c.latencyMs}ms drop=${Math.round(c.dropRate * 100)}% reorder=${Math.round(c.reorderRate * 100)}%`);
    return inspect();
  }

  function step(deltaMs = 50) {
    link.tick(deltaMs);
    agentA.stepPrediction(1);
    agentB.stepPrediction(1);
    room.step(1);
    link.tick(deltaMs);
    add(`Tick ${room.session.tick} · in-flight=${link.getStats().inFlightPackets}`);
    return inspect();
  }

  function flush() {
    link.flushAll();
    // Ensure any dropped-patch resync requests recover completely even under high loss
    const prev = link.getCondition();
    link.setCondition({ dropRate: 0, reorderRate: 0 });
    room.syncAllPeers();
    link.flushAll();
    link.setCondition(prev);
    add(`Flushed & converged at T${room.session.tick}.`);
    return inspect();
  }

  function row(session, label, status) {
    const eA = session.world.getEntity(0);
    const eB = session.world.getEntity(1);
    return {
      label,
      tick: session.tick,
      aX: eA?.get(PositionComponent)?.x ?? 0,
      aHp: eA?.get(StatsComponent)?.hp ?? 0,
      bX: eB?.get(PositionComponent)?.x ?? 0,
      bHp: eB?.get(StatsComponent)?.hp ?? 0,
      hash: session.computeStateHash(),
      rollbacks: status?.rollbacks ?? 0,
      fastPath: status?.fastPathMatches ?? 0,
      resyncs: status?.resyncRequests ?? 0,
    };
  }

  function inspect() {
    const sA = agentA.getStatus();
    const sB = agentB.getStatus();
    const server = row(room.session, 'SERVER');
    const clientA = row(clientASession, 'CLIENT A', sA);
    const clientB = row(clientBSession, 'CLIENT B', sB);
    const matched = server.hash === clientA.hash && server.hash === clientB.hash;
    return {
      server,
      clientA,
      clientB,
      matched,
      net: link.getStats(),
      condition: link.getCondition(),
      factsA: factsA.length,
      factsB: factsB.length,
      log: log.slice(),
    };
  }

  return { actA, actB, strikeA, setNetwork, step, flush, inspect, room };
}
