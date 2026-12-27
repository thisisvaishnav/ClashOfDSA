import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubmissionResultInput } from './submission.types';

const { db, markQuestionSolved } = vi.hoisted(() => ({
  db: { submission: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() } },
  markQuestionSolved: vi.fn(),
}));
vi.mock('../../core/database/db.client', () => ({ db }));
vi.mock('../match/match.service', () => ({ markQuestionSolved }));

import { applySubmissionResult } from './submission.service';

const result: SubmissionResultInput = {
  submissionId: 'original-attempt',
  matchId: 'match',
  userId: 'player',
  questionId: 42,
  testsPassed: 2,
  totalTests: 2,
  status: 'passed',
};

const persisted = {
  id: result.submissionId,
  matchId: result.matchId,
  userId: result.userId,
  questionId: result.questionId,
  status: result.status,
};

describe('applySubmissionResult', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.submission.findUnique.mockResolvedValue(persisted);
    // A newer attempt can still be pending when an older result arrives.
    db.submission.findFirst.mockResolvedValue({ id: 'later-attempt' });
  });

  it('applies the already-persisted result to the original submission only', async () => {
    expect(await applySubmissionResult(result)).toEqual({
      submissionId: 'original-attempt',
      status: 'passed',
    });
    expect(db.submission.findUnique).toHaveBeenCalledWith({
      where: { id: 'original-attempt' },
      select: { id: true, userId: true, matchId: true, questionId: true, status: true },
    });
    expect(db.submission.findFirst).not.toHaveBeenCalled();
    expect(db.submission.update).not.toHaveBeenCalled();
    expect(markQuestionSolved).toHaveBeenCalledWith('match', 'player', 42, 2, 2, 'passed');
  });

  it.each([
    null,
    { ...persisted, userId: 'different-player' },
    { ...persisted, matchId: 'different-match' },
    { ...persisted, questionId: 999 },
    { ...persisted, status: 'failed' },
  ])('ignores missing or mismatched persisted result (%o)', async (row) => {
    db.submission.findUnique.mockResolvedValue(row);

    expect(await applySubmissionResult(result)).toBeNull();
    expect(markQuestionSolved).not.toHaveBeenCalled();
    expect(db.submission.update).not.toHaveBeenCalled();
  });

  it('preserves an error result even with equal zero test counts', async () => {
    db.submission.findUnique.mockResolvedValue({ ...persisted, status: 'error' });

    await applySubmissionResult({ ...result, status: 'error', testsPassed: 0, totalTests: 0 });
    expect(markQuestionSolved).toHaveBeenCalledWith('match', 'player', 42, 0, 0, 'error');
  });
});
