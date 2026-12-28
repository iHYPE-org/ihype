export function getProfileCopy(type: string, name: string) {
  if (type === 'ARTIST') {
    return {
      headline: `${name} is shaping the next chapter.`,
      bio: 'Add your story, current focus, and favorite way to move a room.',
      aboutContent: 'Tell people who you are, what you make, and what drives your work.',
      journalContent: 'Share updates, studio notes, release thoughts, or behind-the-scenes moments.',
      mediaContent: 'Add press pull quotes, playlists, release notes, or audio highlights here.',
      tourContent: 'List upcoming dates, routing plans, and travel notes for booking conversations.',
      merchContent: 'Point fans to limited drops, vinyl, bundles, or whatever your merch table is cooking.'
    };
  }


  if (type === 'VENUE') {
    return {
      headline: `${name} is opening its doors to the next wave.`,
      bio: 'Describe the room, the neighborhood, and the kind of nights you want to host.',
      aboutContent: 'Tell artists what the venue feels like, what it supports, and who it is for.',
      requestContent: 'Set expectations for artist recommendations, booking notes, and how fans should use this request tab.'
    };
  }

  return {
    headline: `${name} is curating a personal listening world.`,
    bio: 'Introduce yourself, the scenes you love, and what you are always looking for next.',
    aboutContent: 'Tell people what kind of fan you are and what sounds stay in rotation.',
    topFiveContent: 'List your current top 5 artists, records, or live moments here.'
  };
}

/** Generated signup prompts are editing hints, not visitor content. */
export function publicProfileCopy(profile: { type: string; name: string; headline?: string | null; aboutContent?: string | null; bio?: string | null }) {
  const defaults = getProfileCopy(profile.type, profile.name);
  const about = profile.aboutContent && profile.aboutContent !== defaults.aboutContent ? profile.aboutContent : '';
  const bio = profile.bio && profile.bio !== defaults.bio ? profile.bio : '';
  const headline = profile.headline && profile.headline !== defaults.headline ? profile.headline : '';
  return { about: about || bio, headline };
}
