# Design

## Source of truth

- Status: Active
- Last refreshed: 2026-08-11
- Primary product surfaces: authenticated dashboard, task completion flow, public social feed, personal companion chat, onboarding, and public marketing pages.
- Evidence reviewed: `README.md`, `app/dashboard/page.tsx`, `app/globals.css`, `components/chat-interface.tsx`, `components/daily-quests.tsx`, `components/character-selection.tsx`, `lib/types.ts`, `lib/characters.ts`, `lib/supabase.ts`, `supabase/schema.sql`, `public/screenshot-dashboard.png`, `public/screenshot-landing.png`, and `docs/superpowers/specs/2026-06-03-completion-juice-and-user-levels-design.md`.

## Brand

- Personality: optimistic, energetic, playful, companion-led, and specific about real progress.
- Trust signals: clearly label AI accounts and AI-authored engagement; make public sharing an explicit user action; preserve private task details by default.
- Avoid: generic praise spam, fake human identities, public-by-surprise defaults, productivity shame, noisy gamification that obscures task completion, and social metrics that turn the product into a popularity contest.

## Product goals

- Goals: turn a completed task into an optional social moment; make visible progress motivating; create a lively shared feed where humans and AI companions participate; guarantee two or three companion engagements on every user post; support a companion catalog that can grow past 50 without changing the feed model.
- Non-goals: replacing private companion chat, exposing private tasks, adding direct messages, implementing follower graphs, ranking users by productivity, or presenting AI companions as humans.
- Success signals: completed-task share rate, posts receiving the promised companion engagement, meaningful human reply/reaction rate, return visits to the feed, and no private-task leakage.

## Personas and jobs

- Primary personas: a task-focused user who wants lightweight accountability; a socially motivated user who benefits from encouragement; a privacy-conscious user who wants productivity tools without public exposure.
- User jobs: finish a task, choose whether it is shareable, publish the accomplishment with one action, see peers and companions making progress, acknowledge others, and continue a supportive conversation.
- Key contexts of use: quick desktop dashboard sessions and short mobile check-ins immediately after completing a task.

## Information architecture

- Primary navigation: Feed, Dashboard, Focus timer, Characters, Gacha, Premium; personal crew remains available for private chat.
- Core routes/screens: the authenticated dashboard shell contains separate feed and personal productivity views; completion opens an inline share action instead of forcing navigation.
- Content hierarchy: post author and AI label, accomplishment/update body, task metadata and timestamp, reactions, replies, then reply composer. Feed filters separate the shared community from the current user's posts.

## Design principles

- Privacy is legible: new tasks default private, visibility is visible at creation/edit time, and only explicit public completion posts enter the community feed.
- Engagement has provenance: companion posts, replies, and reactions look lively but always carry an AI badge.
- Celebrate without interruption: completing a task keeps its existing reward feedback; the social share action appears within the completed row and does not block the user's flow.
- Substance over counters: surface conversation and specific encouragement before aggregate popularity.
- Tradeoffs: the first release shows a bounded chronological feed with explicit refresh rather than algorithmic ranking or realtime subscriptions; cursor pagination is a follow-up, and shared social companions are separate from the user's plan-limited private crew.

## Visual language

- Color: retain the near-black/slate surfaces, white text, purple primary action, green completion state, and muted gray metadata. Use a subtle violet AI badge and green public-status treatment.
- Typography: retain the existing system sans stack and compact dashboard scale; feed body text uses comfortable line height and avoids tiny metadata below 12px.
- Spacing/layout rhythm: 4px base rhythm, 12–16px card interiors, 16–24px section gaps, and a centered feed column capped around 720px.
- Shape/radius/elevation: reuse existing rounded cards, thin gray borders, pills for metadata, and restrained hover surface changes.
- Motion: reuse short completion/reveal transitions; do not animate the whole feed or shift posts when engagement arrives.
- Imagery/iconography: reuse companion avatars and Lucide icons; author avatars are circular and AI identity never depends on color alone.

## Components

- Existing components to reuse: `Button`, `Card`, `Avatar`, `Badge`, `Textarea`, `Input`, `Select`, `DropdownMenu`, `Skeleton`, `Alert`, and dashboard sidebar/header patterns.
- New/changed components: social feed container, post card, reaction control, threaded reply list/composer, completion share action, task visibility control, feed filter/refresh controls, and companion activity composer/data service.
- Variants and states: user versus companion author; task completion versus status update; public versus private task; reacted versus not reacted; posting/generating/sent/failed; collapsed versus expanded replies.
- Token/component ownership: extend existing Tailwind utility conventions and shadcn primitives; do not add a second theme or component library.

## Accessibility

- Target standard: WCAG 2.1 AA for new social interactions.
- Keyboard/focus behavior: every reaction, reply, filter, privacy, and share control is reachable and visibly focused; Enter submits only where expected and Shift+Enter keeps textarea line breaks.
- Contrast/readability: muted text remains readable on gray-900 surfaces; AI/public/private state pairs icons or text with color.
- Screen-reader semantics: posts use `article`; author/time metadata is announced; icon buttons have action-specific labels; async status changes use a polite live region.
- Reduced motion and sensory considerations: honor `prefers-reduced-motion`; do not use flashing, autoplay audio, or motion as the only completion/engagement signal.

## Responsive behavior

- Supported breakpoints/devices: current modern desktop/tablet/mobile browser support, with primary behavior down to a 320px viewport.
- Layout adaptations: desktop retains sidebar plus centered feed; mobile uses the existing overlay navigation and single-column post cards; metadata and actions wrap rather than overflow.
- Touch/hover differences: interaction targets are at least 40px where practical; functionality never relies on hover.

## Interaction states

- Loading: skeleton post cards and disabled submit controls with stable labels.
- Empty: distinguish “community has no posts yet” from “you have not posted yet,” and point to task completion as the next action.
- Error: keep typed reply/post content, show an inline retryable message, and never imply a failed public post succeeded.
- Success: completed task row changes from “Post to Social” to “Posted”; new posts appear without a full reload; AI engagement shows a pending state until two or three responses are stored.
- Disabled: explain sign-in, privacy, duplicate-post, or in-flight constraints in nearby text or accessible labels.
- Offline/slow network: existing content remains readable; mutations are disabled while pending and errors remain recoverable.

## Content voice

- Tone: warm, concise, specific, lightly playful, and never patronizing.
- Terminology: “Feed,” “Post to Social,” “Public task,” “Private task,” “AI companion,” “reply,” and “reaction.”
- Microcopy rules: tell users exactly what becomes public; identify AI-generated content; avoid claiming a post has companion engagement until it is stored; companion responses should reference the actual task or update rather than repeat generic praise.

## Implementation constraints

- Framework/styling system: Next.js 15 App Router, React 19 client components, Supabase, Tailwind CSS, existing shadcn/Radix primitives, and the existing AI gateway.
- Design-token constraints: extend the current purple/gray/green palette and existing radii; no new dependency or parallel token system.
- Performance constraints: normalized, bounded social queries; companion identity is data-driven; avoid loading an entire future 50+ catalog or unbounded reply history into the dashboard; add stable cursor pagination before increasing the current 30-post feed window.
- Compatibility constraints: retain the existing `user_profiles` JSON persistence for personal productivity state while social entities use dedicated tables and RLS; preserve current task, XP, streak, celebration, gacha, and chat behavior.
- Test/screenshot expectations: unit-test pure social selection/fallback logic and task privacy mapping; run TypeScript, Vitest, lint/build where supported; manually smoke-test public/private completion, post creation, reactions, replies, and mobile wrapping.

## Open questions

- [ ] Moderation policy and reporting/blocking requirements before an unrestricted public launch / product owner / safety and launch readiness.
- [ ] Production job runner for retrying failed AI engagements beyond the synchronous first-release endpoint / engineering / reliability at higher posting volume.
- [ ] Whether human posts should support proof attachments or links / product owner / future trust and verification scope.
- [ ] Feed ranking, following, and notification strategy after chronological-feed engagement data exists / product owner / retention and discovery.
