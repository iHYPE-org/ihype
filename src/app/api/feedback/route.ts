import { Prisma } from '@prisma/client/edge';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { recordAuditEvent } from '@/lib/audit';
import { db } from '@/lib/db';
import { consumeRateLimit, rateLimitHeaders, rateLimitKey } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';

const voteSchema = z.object({
  action: z.literal('vote'),
  id: z.string().cuid(),
});

const proposalSchema = z.object({
  title: z.string().trim().min(4).max(140),
  description: z.string().trim().min(12).max(2000),
});

async function getMember(userId: string | undefined) {
  if (!userId) return null;
  return db.user.findFirst({
    where: { id: userId },
    select: { id: true, role: true },
  });
}

const BALLOT_PAGE_SIZE = 50;
const HISTORY_PAGE_SIZE = 20;

function pageNumber(value: string | null) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? Math.min(number, 10000) : 1;
}

export async function GET(request: NextRequest) {
  const session = await auth();
  const member = await getMember(session?.user?.id);
  const fan = member?.role === 'FAN' ? member : null;
  const now = new Date();
  const votingWindow = {
    status: 'open',
    votingOpensAt: { lte: now },
    OR: [{ votingClosesAt: null }, { votingClosesAt: { gt: now } }],
  };
  const history = {
    status: { in: ['open', 'planned', 'in_progress', 'shipped'] },
    NOT: votingWindow,
  };
  const includeVotes = {
    featureVotes: {
      where: { userId: fan?.id ?? '__anonymous__' },
      select: { id: true },
      take: 1,
    },
  } as const;
  const activePage = pageNumber(request.nextUrl.searchParams.get('activePage'));
  const historyPage = pageNumber(request.nextUrl.searchParams.get('historyPage'));
  const [activeRequests, historyRequests] = await Promise.all([
    db.featureRequest.findMany({
      where: votingWindow,
      orderBy: [{ votingOpensAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      skip: (activePage - 1) * BALLOT_PAGE_SIZE, take: BALLOT_PAGE_SIZE + 1,
      include: includeVotes,
    }),
    db.featureRequest.findMany({
      where: history,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (historyPage - 1) * HISTORY_PAGE_SIZE, take: HISTORY_PAGE_SIZE + 1,
      include: includeVotes,
    }),
  ]);
  const requests = [
    ...activeRequests.slice(0, BALLOT_PAGE_SIZE),
    ...historyRequests.slice(0, HISTORY_PAGE_SIZE),
  ];
  return NextResponse.json({
    eligible: Boolean(fan),
    canSuggest: Boolean(member),
    hasMoreActive: activeRequests.length > BALLOT_PAGE_SIZE,
    hasMoreHistory: historyRequests.length > HISTORY_PAGE_SIZE,
    requests: requests.map((request) => ({
      id: request.id,
      title: request.title,
      description: request.description,
      votes: request.votes,
      status: request.status,
      createdAt: request.createdAt,
      votingOpensAt: request.votingOpensAt,
      votingClosesAt: request.votingClosesAt,
      quorumRequired: request.quorumRequired,
      quorumMet: request.votes >= request.quorumRequired,
      resultPublishedAt: request.resultPublishedAt,
      securityException: request.securityException,
      securityExceptionNote: request.securityExceptionNote,
      hasVoted: fan ? request.featureVotes.length > 0 : false,
      votingOpen:
        request.status === 'open'
        && request.votingOpensAt.getTime() <= now.getTime()
        && (!request.votingClosesAt || request.votingClosesAt.getTime() > now.getTime()),
    })),
  });
}

export async function POST(request: NextRequest) {
  const session = await auth();
  const member = await getMember(session?.user?.id);
  const fan = member?.role === 'FAN' ? member : null;
  if (!member) {
    return NextResponse.json(
      { error: 'Sign in to suggest product changes.' },
      { status: 403 },
    );
  }

  const ip = readClientAddress(request);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON.' }, { status: 400 });
  }

  const vote = voteSchema.safeParse(body);
  if (vote.success) {
    if (!fan) return NextResponse.json({ error: 'A fan account is required to vote.' }, { status: 403 });
    const rateLimit = await consumeRateLimit(
      rateLimitKey('community-vote', fan.id, ip),
      { limit: 30, windowMs: 60 * 60 * 1000 },
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many vote attempts.' },
        { status: 429, headers: rateLimitHeaders(rateLimit) },
      );
    }

    const proposal = await db.featureRequest.findUnique({
      where: { id: vote.data.id },
      select: { id: true, status: true, votingOpensAt: true, votingClosesAt: true, userId: true, title: true },
    });
    const now = new Date();
    if (
      !proposal
      || proposal.status !== 'open'
      || proposal.votingOpensAt > now
      || (proposal.votingClosesAt && proposal.votingClosesAt <= now)
    ) {
      return NextResponse.json({ error: 'Voting is closed for this proposal.' }, { status: 409 });
    }

    try {
      const updated = await db.$transaction(async (tx) => {
        await tx.featureVote.create({
          data: { featureRequestId: proposal.id, userId: fan.id },
        });
        const result = await tx.featureRequest.update({
          where: { id: proposal.id },
          data: { votes: { increment: 1 } },
          select: { votes: true, quorumRequired: true },
        });
        // Only the proposal author, once at its actual quorum threshold.
        // Keep this in the vote transaction, so no alert precedes the vote.
        if (result.votes === result.quorumRequired && proposal.userId) {
          const author = await tx.user.findUnique({ where: { id: proposal.userId }, select: { id: true } });
          if (author) {
            const id = `community-quorum:${proposal.id}`;
            await tx.notification.upsert({
              where: { id },
              create: { id, userId: author.id, type: 'COMMUNITY_VOTE', body: `Your proposal “${proposal.title}” reached its voting quorum.`, link: '/app/me/info/community' },
              update: {},
            });
          }
        }
        return result;
      });
      await recordAuditEvent({
        actorUserId: fan.id,
        action: 'community_vote_cast',
        entityType: 'FeatureRequest',
        entityId: proposal.id,
        ipAddress: ip,
      });
      return NextResponse.json({
        ok: true,
        votes: updated.votes,
        quorumMet: updated.votes >= updated.quorumRequired,
        hasVoted: true,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return NextResponse.json({ error: 'You already voted on this proposal.' }, { status: 409 });
      }
      throw error;
    }
  }

  const proposal = proposalSchema.safeParse(body);
  if (!proposal.success) {
    return NextResponse.json(
      { error: proposal.error.issues[0]?.message ?? 'Invalid proposal.' },
      { status: 400 },
    );
  }

  const rateLimit = await consumeRateLimit(
    rateLimitKey('community-proposal', member.id, ip),
    { limit: 2, windowMs: 24 * 60 * 60 * 1000 },
  );
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'You can submit two proposals per day.' },
      { status: 429, headers: rateLimitHeaders(rateLimit) },
    );
  }

  const created = await db.featureRequest.create({
    data: {
      userId: member.id,
      status: 'pending_review',
      title: proposal.data.title,
      description: proposal.data.description,
      votingClosesAt: null,
      quorumRequired: 1,
    },
  });
  await recordAuditEvent({
    actorUserId: member.id,
    action: 'community_proposal_created',
    entityType: 'FeatureRequest',
    entityId: created.id,
    ipAddress: ip,
  });
  return NextResponse.json({ ok: true }, { status: 201 });
}
