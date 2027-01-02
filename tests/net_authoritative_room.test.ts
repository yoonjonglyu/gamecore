import { describe, it, expect } from 'vitest';
import {
  createSimulationSession,
  verifySessionReplay,
  PositionComponent,
  StatsComponent,
  SpatialGridSystem,
  type SessionFact,
} from '../src/index';
import {
  SYNC_PROTOCOL_VERSION,
  encodeWireMessage,
  decodeWireMessage,
  SimulatedNetworkLink,
  AuthoritativeRoom,
  ClientSessionAgent,
} from '../src/entries/net';

type NetActions = {
  move: { dx: number; dy: number };
  strike: { targetId: number; dmg: number };
};

function makeSession(seed: string, incrementalHashing: boolean) {
  const grid = new SpatialGridSystem({ gridOptions: { cellSize: 4 } });
  return createSimulationSession<NetActions>({
    seed,
    clock: { mode: 'turn' },
    incrementalHashing,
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
          const id = ctx.actor === 'p1' ? 0 : 1;
          ctx.edit(id, PositionComponent, (pos) => {
            pos.x = Math.max(-20, Math.min(20, pos.x + p.dx));
            pos.y = Math.max(-20, Math.min(20, pos.y + p.dy));
          });
          ctx.emitFact('move', { actor: ctx.actor, dx: p.dx, dy: p.dy });
        },
      },
      strike: {
        handler: (p, ctx) => {
          ctx.edit(p.targetId, StatsComponent, (s) => {
            s.hp = Math.max(0, s.hp - p.dmg);
          });
          ctx.emitFact('strike', { from: ctx.actor, targetId: p.targetId, dmg: p.dmg });
        },
      },
    },
  });
}

function setupArena(opts: {
  incrementalHashing: boolean;
  seed?: string;
  latencyMs?: number;
  jitterMs?: number;
  dropRate?: number;
  duplicateRate?: number;
  reorderRate?: number;
  wireEncode?: boolean;
  recordReplay?: boolean;
  maxInputsPerClientPerTick?: number;
}) {
  const seed = opts.seed ?? 'net-seed-1';
  const link = new SimulatedNetworkLink({
    seed: `${seed}-link`,
    latencyMs: opts.latencyMs ?? 0,
    jitterMs: opts.jitterMs ?? 0,
    dropRate: opts.dropRate ?? 0,
    duplicateRate: opts.duplicateRate ?? 0,
    reorderRate: opts.reorderRate ?? 0,
    wireEncode: opts.wireEncode ?? true,
  });

  const serverSession = makeSession(seed, opts.incrementalHashing);
  serverSession.world.createEntity('p1').add(new PositionComponent(0, 0)).add(new StatsComponent({ hp: 100, maxHp: 100 }));
  serverSession.world.createEntity('p2').add(new PositionComponent(5, 0)).add(new StatsComponent({ hp: 100, maxHp: 100 }));

  const room = new AuthoritativeRoom({
    sessionId: 'room-net',
    session: serverSession,
    transport: link.serverTransport,
    recordReplay: opts.recordReplay,
    maxInputsPerClientPerTick: opts.maxInputsPerClientPerTick,
  });

  const facts1: SessionFact[] = [];
  const facts2: SessionFact[] = [];

  const c1 = new ClientSessionAgent({
    clientId: 'c1',
    actor: 'p1',
    session: makeSession(seed, opts.incrementalHashing),
    transport: link.createClientTransport('c1'),
    expectedSessionId: 'room-net',
    onConfirmedFacts: (f) => facts1.push(...f),
  });
  const c2 = new ClientSessionAgent({
    clientId: 'c2',
    actor: 'p2',
    session: makeSession(seed, opts.incrementalHashing),
    transport: link.createClientTransport('c2'),
    expectedSessionId: 'room-net',
    onConfirmedFacts: (f) => facts2.push(...f),
  });

  return { link, room, serverSession, c1, c2, facts1, facts2 };
}

describe('ryuis-gamecore/net — SyncProtocol', () => {
  it('encodes/decodes valid wire messages and rejects bad version, unknown kind, and prototype pollution', () => {
    const valid = {
      v: SYNC_PROTOCOL_VERSION,
      kind: 'join' as const,
      clientId: 'c1',
      actor: 'p1',
      manifestId: 'abc',
    };
    const encoded = encodeWireMessage(valid);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) {
      const decoded = decodeWireMessage(encoded.value);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) expect(decoded.value).toEqual(valid);
    }

    expect(decodeWireMessage({ ...valid, v: 99 }).ok).toBe(false);
    expect(decodeWireMessage({ v: 1, kind: 'bogus', clientId: 'c1' }).ok).toBe(false);
    expect(
      decodeWireMessage('{"v":1,"kind":"join","clientId":"c1","actor":"p1","__proto__":{"evil":true}}').ok,
    ).toBe(false);
  });
});

describe.each([false, true])(
  'ryuis-gamecore/net — AuthoritativeRoom & ClientSessionAgent (incrementalHashing=%s)',
  (incrementalHashing) => {
    it('matches via fast-path with zero rollbacks on lossless network and records verifiable replay', () => {
      const { link, room, serverSession, c1, c2, facts1 } = setupArena({
        incrementalHashing,
        recordReplay: true,
        wireEncode: true,
      });

      c1.connect();
      c2.connect();
      link.flushAll();
      expect(room.peerCount).toBe(2);
      expect(c1.getStatus().connected).toBe(true);
      expect(c2.getStatus().connected).toBe(true);

      const baseRollbacks = c1.getStatus().rollbacks;
      const baseFastPath = c1.getStatus().fastPathMatches;

      // Submit c1's input for tick 1 -> c1 matches server via fast-path (0 extra rollbacks)
      expect(c1.sendInput('move', { dx: 1, dy: 0 }, 1).ok).toBe(true);
      link.flushAll();

      c1.stepPrediction(1);
      c2.stepPrediction(1);
      expect(room.step(1).ok).toBe(true);
      link.flushAll();

      expect(c1.session.computeStateHash()).toBe(serverSession.computeStateHash());
      expect(c2.session.computeStateHash()).toBe(serverSession.computeStateHash());
      expect(c1.getStatus().rollbacks).toBe(baseRollbacks);
      expect(c1.getStatus().fastPathMatches).toBeGreaterThan(baseFastPath);
      expect(facts1.filter((f) => f.tick === 1 && f.type === 'move')).toHaveLength(1);

      const replay = room.exportReplay()!;
      const replaySession = makeSession('net-seed-1', incrementalHashing);
      const verified = verifySessionReplay(replaySession, replay);
      expect(verified.ok).toBe(true);
      expect(verified.finalHash).toBe(serverSession.computeStateHash());

      c1.disconnect();
      c2.disconnect();
      room.close();
    });

    it('converges all peers after 30 ticks under heavy latency, jitter, drop, reorder, and duplication', () => {
      const { link, room, serverSession, c1, c2 } = setupArena({
        incrementalHashing,
        seed: 'lossy-stress',
        latencyMs: 60,
        jitterMs: 30,
        dropRate: 0.25,
        reorderRate: 0.2,
        duplicateRate: 0.1,
        wireEncode: true,
      });

      // Connect on clean link first so initial join completes
      const savedCond = link.getCondition();
      link.setCondition({ latencyMs: 0, jitterMs: 0, dropRate: 0, reorderRate: 0, duplicateRate: 0 });
      c1.connect();
      c2.connect();
      link.flushAll();
      link.setCondition(savedCond);

      for (let t = 1; t <= 30; t++) {
        c1.sendInput('move', { dx: t % 2 === 0 ? 1 : -1, dy: 0 });
        c2.sendInput('strike', { targetId: 0, dmg: 1 });
        link.tick(45);
        c1.stepPrediction(1);
        c2.stepPrediction(1);
        room.step(1);
        link.tick(45);
      }

      // Restore clean delivery to flush in-flight packets and complete any resync requests
      link.flushAll();
      link.setCondition({ latencyMs: 0, jitterMs: 0, dropRate: 0, reorderRate: 0, duplicateRate: 0 });
      room.syncAllPeers();
      link.flushAll();

      const serverHash = serverSession.computeStateHash();
      expect(c1.session.computeStateHash()).toBe(serverHash);
      expect(c2.session.computeStateHash()).toBe(serverHash);
      expect(link.getStats().droppedPackets).toBeGreaterThan(0);

      c1.disconnect();
      c2.disconnect();
      room.close();
    });

    it('rejects actor spoofing, rate-limit floods, and manifest mismatches; supports late-joining peers', () => {
      const { link, room, serverSession, c1 } = setupArena({
        incrementalHashing,
        seed: 'security-seed',
        maxInputsPerClientPerTick: 2,
        wireEncode: true,
      });

      const rogueTransport = link.createClientTransport('rogue');
      const rogueErrors: string[] = [];
      const acks: Array<{ accepted: boolean; code?: string }> = [];
      rogueTransport.onMessage((raw) => {
        const dec = decodeWireMessage(raw);
        if (!dec.ok) return;
        if (dec.value.kind === 'error') rogueErrors.push(dec.value.code);
        if (dec.value.kind === 'input_ack') acks.push({ accepted: dec.value.accepted, code: dec.value.code });
      });

      // Manifest mismatch join rejected
      rogueTransport.send({ v: 1, kind: 'join', clientId: 'rogue', actor: 'p2', manifestId: 'wrong-manifest' });
      link.flushAll();
      expect(rogueErrors).toContain('manifest_mismatch');

      // Valid join then actor spoofing rejected
      rogueTransport.send({ v: 1, kind: 'join', clientId: 'rogue', actor: 'p2', manifestId: serverSession.manifestId });
      link.flushAll();
      rogueTransport.send({
        v: 1,
        kind: 'input',
        clientId: 'rogue',
        input: { type: 'move', actor: 'p1', seq: 1, tick: 1, payload: { dx: 5, dy: 0 } },
      });
      link.flushAll();
      expect(acks[0]).toEqual({ accepted: false, code: 'validation_failed' });

      // Rate-limit enforcement (max 2 accepted inputs per tick)
      for (let i = 1; i <= 3; i++) {
        rogueTransport.send({
          v: 1,
          kind: 'input',
          clientId: 'rogue',
          input: { type: 'move', actor: 'p2', seq: i, tick: 1, payload: { dx: 1, dy: 0 } },
        });
      }
      link.flushAll();
      expect(acks.slice(1).map((a) => a.accepted)).toEqual([true, true, false]);

      // Advance server 3 ticks, then late-join c1 and confirm exact hash sync
      room.step(1);
      room.step(1);
      room.step(1);
      c1.connect();
      link.flushAll();
      expect(c1.session.tick).toBe(3);
      expect(c1.session.computeStateHash()).toBe(serverSession.computeStateHash());

      // Subsequent tick replicates via delta patch cleanly
      room.step(1);
      link.flushAll();
      expect(c1.session.tick).toBe(4);
      expect(c1.session.computeStateHash()).toBe(serverSession.computeStateHash());

      c1.disconnect();
      room.close();
    });
  },
);
