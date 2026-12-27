import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { db, tx, emitToMatch, leaveMatchRoom } = vi.hoisted(() => {
  const tx = {
    match: { updateMany: vi.fn() },
    matchParticipant: { update: vi.fn() },
    user: { update: vi.fn() },
  };
  return {
    tx,
    db: {
      $queryRawUnsafe: vi.fn(),
      match: { create: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn(),
    },
    emitToMatch: vi.fn(),
    leaveMatchRoom: vi.fn(),
  };
});

vi.mock('../../core/database/db.client', () => ({ db }));
vi.mock('../../config/env.config', () => ({
  MATCH_DURATION_MINUTES: 1,
  MATCH_QUESTIONS_COUNT: 1,
}));
vi.mock('../../core/socket/socket.manager', () => ({
  emitToMatch,
  emitToUser: vi.fn(),
  joinMatchRoom: vi.fn(),
  leaveMatchRoom,
}));

import {
  cleanupAllMatches,
  createMatch,
  endMatch,
  getActiveMatch,
  markPlayerReady,
  markQuestionSolved,
} from './match.service';

const player1 = { userId: 'p1', userName: 'Player 1', rating: 1200 };
const player2 = { userId: 'p2', userName: 'Player 2', rating: 1200 };
const finishedEvents = () => emitToMatch.mock.calls.filter(([, event]) => event === 'match:ended');

async function runningMatch() {
  await createMatch(player1, player2);
  markPlayerReady('m1', 'p1');
  markPlayerReady('m1', 'p2');
  await vi.advanceTimersByTimeAsync(6000);
  expect(getActiveMatch('m1')?.status).toBe('running');
}

describe('match finalization', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    db.$queryRawUnsafe.mockResolvedValue([
      { id: 42, category: 'arrays', difficulty: 'easy', question: 'Find the sum' },
    ]);
    db.match.create.mockResolvedValue({ id: 'm1' });
    db.match.updateMany.mockResolvedValue({ count: 1 });
    tx.match.updateMany.mockResolvedValue({ count: 1 });
    tx.matchParticipant.update.mockResolvedValue({});
    tx.user.update.mockResolvedValue({});
    db.$transaction.mockImplementation((callback) => callback(tx));
  });

  afterEach(() => {
    cleanupAllMatches();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('writes the result and both ratings in one transaction, once', async () => {
    await runningMatch();

    const results = await Promise.all([
      endMatch('m1', 'p1'),
      endMatch('m1', 'p2'),
    ]);

    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.match.updateMany).toHaveBeenCalledWith({
      where: { id: 'm1', status: { not: 'FINISHED' } },
      data: { status: 'FINISHED', winnerId: 'p1', endedAt: expect.any(Date) },
    });
    for (const [userId, change] of [['p1', 16], ['p2', -16]] as const) {
      expect(tx.matchParticipant.update).toHaveBeenCalledWith({
        where: { matchId_userId: { matchId: 'm1', userId } },
        data: { ratingChange: change },
      });
      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: userId },
        data: { rating: { increment: change } },
      });
    }
    const payload = { matchId: 'm1', winnerId: 'p1', ratingChanges: { p1: 16, p2: -16 } };
    expect(results).toEqual([payload, null]);
    expect(finishedEvents()).toEqual([['m1', 'match:ended', payload]]);
    expect(leaveMatchRoom).toHaveBeenCalledTimes(2);
    expect(getActiveMatch('m1')).toBeUndefined();
  });

  it('retains the first winner and retries when a rating update fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runningMatch();
    tx.user.update.mockRejectedValueOnce(new Error('database unavailable'));

    markQuestionSolved('m1', 'p1', 42, 1, 1, 'passed');
    await vi.advanceTimersByTimeAsync(0);

    expect(getActiveMatch('m1')?.status).toBe('finalizing');
    expect(finishedEvents()).toHaveLength(0);
    expect(leaveMatchRoom).not.toHaveBeenCalled();
    const firstClaim = tx.match.updateMany.mock.calls[0]?.[0];

    // Ignore a competing result while the first outcome awaits persistence.
    markQuestionSolved('m1', 'p2', 42, 1, 1, 'passed');
    await vi.advanceTimersByTimeAsync(1000);

    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.match.updateMany.mock.calls[1]?.[0]).toEqual(firstClaim);
    expect(finishedEvents()).toEqual([[
      'm1', 'match:ended',
      { matchId: 'm1', winnerId: 'p1', ratingChanges: { p1: 16, p2: -16 } },
    ]]);
    expect(getActiveMatch('m1')).toBeUndefined();
  });

  it('does not apply ratings or publish a new result if the match is already finished', async () => {
    await runningMatch();
    tx.match.updateMany.mockResolvedValueOnce({ count: 0 });

    expect(await endMatch('m1', 'p1')).toBeNull();
    expect(tx.matchParticipant.update).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(finishedEvents()).toHaveLength(0);
    expect(getActiveMatch('m1')).toBeUndefined();
  });

  it('does not award points to errored, empty, or unrelated submissions', async () => {
    await runningMatch();

    markQuestionSolved('m1', 'p1', 42, 0, 0, 'error');
    markQuestionSolved('m1', 'p1', 42, 0, 0, 'passed');
    markQuestionSolved('m1', 'p1', 999, 1, 1, 'passed');

    expect(getActiveMatch('m1')?.players[0].solved.size).toBe(0);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('guards the start-status write against overwriting a completed match', async () => {
    await runningMatch();
    expect(db.match.updateMany).toHaveBeenCalledWith({
      where: { id: 'm1', status: 'WAITING' },
      data: { status: 'RUNNING', startedAt: expect.any(Date) },
    });
  });
});
