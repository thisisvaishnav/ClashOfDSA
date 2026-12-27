import { db } from '../../core/database/db.client';
import { markQuestionSolved } from '../match/match.service';
import type {
  CreateSubmissionInput,
  SubmissionListItem,
  SubmissionResultInput,
  SubmissionStatus,
} from './submission.types';

export const createSubmission = async (
  userId: string,
  input: CreateSubmissionInput,
) => {
  return db.submission.create({
    data: {
      userId,
      questionId: input.questionId,
      matchId: input.matchId,
      code: input.code,
      status: 'pending',
    },
  });
};

export const getUserSubmissions = async (
  userId: string,
  page: number,
  limit: number,
): Promise<SubmissionListItem[]> => {
  const skip = (page - 1) * limit;
  const submissions = await db.submission.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    skip,
    take: limit,
    select: { id: true, questionId: true, status: true, createdAt: true },
  });

  return submissions.map((submission) => ({
    id: submission.id,
    questionId: submission.questionId,
    status: submission.status as SubmissionStatus,
    createdAt: submission.createdAt.toISOString(),
  }));
};

export const getMatchSubmissions = async (
  matchId: string,
): Promise<SubmissionListItem[]> => {
  const submissions = await db.submission.findMany({
    where: { matchId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, questionId: true, status: true, createdAt: true },
  });

  return submissions.map((submission) => ({
    id: submission.id,
    questionId: submission.questionId,
    status: submission.status as SubmissionStatus,
    createdAt: submission.createdAt.toISOString(),
  }));
};

export const applySubmissionResult = async (input: SubmissionResultInput) => {
  // The worker persists the terminal status before publishing its result.
  // Look up that exact submission; selecting a pending row can update a
  // different attempt when multiple submissions are processed concurrently.
  const submission = await db.submission.findUnique({
    where: { id: input.submissionId },
    select: { id: true, userId: true, matchId: true, questionId: true, status: true },
  });

  if (!submission ||
      submission.userId !== input.userId ||
      submission.matchId !== input.matchId ||
      submission.questionId !== input.questionId ||
      submission.status !== input.status) return null;

  markQuestionSolved(
    submission.matchId,
    submission.userId,
    submission.questionId,
    input.testsPassed,
    input.totalTests,
    input.status,
  );

  return { submissionId: submission.id, status: input.status };
};
