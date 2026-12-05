/**
 * A guided tour is offered automatically only once per installation: it counts as seen the moment
 * it appears, however the user leaves it. The help button can still replay it on demand.
 */
export interface TourRef {
    id: string;
    version: number;
}

const PREFIX = 'dms:tour:';

/** Also matches the per-user keys (`dms:tour:<userId>:<id>:v<n>`) written by earlier releases. */
export function hasSeenTour(storage: Pick<Storage, 'length' | 'key'>, tour: TourRef): boolean {
    const suffix = `:${tour.id}:v${tour.version}`;
    for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(PREFIX) && key.endsWith(suffix)) return true;
    }
    return false;
}

export function markTourSeen(storage: Pick<Storage, 'setItem'>, tour: TourRef): void {
    storage.setItem(
        `${PREFIX}${tour.id}:v${tour.version}`,
        JSON.stringify({ status: 'shown', version: tour.version, at: new Date().toISOString() })
    );
}
