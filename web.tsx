// Web facet: replaces `AnswerFoot` with a wrapper that shows generation speed (`t/s`) next to the answer's timestamp.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, componentOf } from "@earendil-works/pi-roam/v1/web";
import { AnswerFoot, type AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { AnswerFootWithSpeed } from "./answer-foot.tsx";
import { messages } from "./messages.ts";
import { SpeedStores } from "./store.ts";

export default defineFacet((_host, self) => {
	const stores = new SpeedStores();
	self.contribute(Components, [
		componentOf(AnswerFoot, (props: AnswerFootProps) => <AnswerFootWithSpeed {...props} stores={stores} />, {
			replaces: true,
		}),
	]);
	self.contribute(Translations, messages.translations);
});
