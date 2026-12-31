/**
 * @module systems/TurnSystem
 * 턴제 전투의 라운드(Round)와 턴(Turn) 순서를 관리하는 오케스트레이터 시스템.
 *
 * 주요 기능:
 *  - 속도(Stats.speed) 또는 TurnComponent.initiative 기반으로 턴 순서 정렬
 *  - 사망한 엔티티(StatsComponent.isDead) 턴 스킵
 *  - startRound(), nextTurn(), endTurn()을 통한 턴 진행
 *  - 턴 시작 시 TurnComponent.resetAP() 호출
 *  - 라운드 및 턴 라이프사이클 이벤트 발행
 */

import { ComponentType } from '../core/Component';
import { Entity } from '../core/Entity';
import { System } from '../core/System';
import { CoreEvents } from '../events';
import { TurnComponent } from '../components/TurnComponent';
import { StatsComponent } from '../components/StatsComponent';
import { ExtendedStatsComponent } from '../components/ExtendedStatsComponent';
import { StatModsComponent } from '../components/StatModsComponent';

export class TurnSystem extends System<CoreEvents> {
  readonly query: ComponentType[] = [TurnComponent];

  private _round: number = 0;
  private _turnQueue: number[] = [];
  private _currentIndex: number = -1;
  private _cachedEntities: Entity[] = [];

  get currentRound(): number {
    return this._round;
  }

  get turnQueue(): number[] {
    return [...this._turnQueue];
  }

  get currentEntityId(): number | undefined {
    if (this._currentIndex >= 0 && this._currentIndex < this._turnQueue.length) {
      return this._turnQueue[this._currentIndex];
    }
    return undefined;
  }

  get isRoundActive(): boolean {
    return this._currentIndex >= 0 && this._currentIndex < this._turnQueue.length;
  }

  update(entities: Entity[], _delta: number): void {
    this._cachedEntities = entities;
  }

  /**
   * 새로운 라운드를 시작한다.
   * 생존한 모든 엔티티의 이니셔티브/속도를 비교하여 턴 큐를 구성하고 첫 번째 턴을 시작한다.
   */
  startRound(entities?: Entity[]): void {
    if (entities) {
      this._cachedEntities = entities;
    }
    const list = this._cachedEntities;
    const living = list.filter((e) => {
      const stats = e.get(StatsComponent);
      const ext = e.get(ExtendedStatsComponent);
      return !(stats?.isDead || ext?.isDead);
    });

    // 이니셔티브 기준 내림차순 정렬 (StatModsComponent 버프/장비 속도 반영)
    living.sort((a, b) => {
      const getSpd = (ent: Entity) => {
        const turnInit = ent.get(TurnComponent)?.initiative;
        if (turnInit !== undefined) return turnInit;
        const stats = ent.get(StatsComponent);
        if (stats) return stats.computedSpeed(ent.get(StatModsComponent));
        return ent.get(ExtendedStatsComponent)?.get('speed') ?? 0;
      };
      return getSpd(b) - getSpd(a);
    });

    this._round++;
    this._turnQueue = living.map((e) => e.id);
    this._currentIndex = -1;

    this.bus.emit('turn:round:started', {
      round: this._round,
      turnOrder: this.turnQueue,
    });

    // 첫 번째 턴으로 진행
    this.nextTurn();
  }

  /**
   * 다음 생존 엔티티의 턴으로 전환한다.
   * 라운드의 모든 턴이 종료되면 turn:round:ended 이벤트를 발행한다.
   */
  nextTurn(): number | undefined {
    const prevId = this.currentEntityId;
    if (prevId !== undefined) {
      this.bus.emit('turn:ended', {
        round: this._round,
        entityId: prevId,
      });
    } else if (this._round === 0 || this._currentIndex >= this._turnQueue.length) {
      // 이미 라운드가 종료되었거나 시작되지 않았으면 중복 turn:round:ended 발행 방지
      return undefined;
    }

    this._currentIndex++;

    // 사망한 엔티티는 건너뛰기
    while (this._currentIndex < this._turnQueue.length) {
      const nextId = this._turnQueue[this._currentIndex];
      const entity = this._cachedEntities.find((e) => e.id === nextId);

      // 엔티티가 존재하고 살아있는 경우 해당 턴 시작
      if (entity) {
        const stats = entity.get(StatsComponent);
        const ext = entity.get(ExtendedStatsComponent);
        const isDead = Boolean(stats?.isDead || ext?.isDead);
        if (!isDead) {
          const turn = entity.get(TurnComponent);
          if (turn) turn.resetAP();

          this.bus.emit('turn:started', {
            round: this._round,
            entityId: nextId,
            turnIndex: this._currentIndex,
          });
          return nextId;
        }
      }

      this._currentIndex++;
    }

    // 모든 턴 종료 -> 라운드 완료
    this.bus.emit('turn:round:ended', { round: this._round });
    return undefined;
  }

  /**
   * 특정 엔티티의 턴을 종료하고 다음으로 넘긴다.
   * 현재 활성 턴의 엔티티가 아니면 무시된다.
   */
  endTurn(entityId: number): boolean {
    if (this.currentEntityId === entityId) {
      this.nextTurn();
      return true;
    }
    return false;
  }

  /**
   * 체크포인트 직렬화를 위해 현재 라운드·턴 큐·커서 상태를 추출한다.
   */
  exportState(): TurnSystemState {
    return {
      round: this._round,
      turnQueue: [...this._turnQueue],
      currentIndex: this._currentIndex,
    };
  }

  /**
   * 직렬화된 턴 시스템 상태를 복원한다. 게임 이벤트는 재발행하지 않는다.
   */
  importState(state: TurnSystemState, entities?: Entity[]): void {
    this._round = Number.isInteger(state.round) && state.round >= 0 ? state.round : 0;
    this._turnQueue = Array.isArray(state.turnQueue)
      ? state.turnQueue.filter((id) => Number.isSafeInteger(id) && id >= 0)
      : [];
    this._currentIndex = Number.isInteger(state.currentIndex) ? state.currentIndex : -1;
    if (entities) {
      this._cachedEntities = [...entities];
    }
  }
}

export interface TurnSystemState {
  round: number;
  turnQueue: number[];
  currentIndex: number;
}
