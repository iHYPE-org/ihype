/** UTC calendar quarters keep review and voting boundaries independent of client time zones. */
export function communityQuarter(date: Date) {
  const year = date.getUTCFullYear();
  const month = Math.floor(date.getUTCMonth() / 3) * 3;
  return {
    label: year + '-Q' + (month / 3 + 1),
    start: new Date(Date.UTC(year, month, 1)),
    end: new Date(Date.UTC(year, month + 3, 1)),
  };
}

export function canAggregateSuggestion(createdAt: Date, now: Date) {
  return createdAt < communityQuarter(now).start;
}
