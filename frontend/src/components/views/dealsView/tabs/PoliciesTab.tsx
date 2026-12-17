import { PoliciesTabView } from './PoliciesTabView';
import { PolicyRecognitionStatus } from './PolicyRecognitionStatus';
import { InlineAlert } from '../../../common/InlineAlert';
import { usePoliciesTabController, type PoliciesTabProps } from './usePoliciesTabController';

export function PoliciesTab(props: PoliciesTabProps) {
  const viewModel = usePoliciesTabController(props);
  return (
    <>
      <PolicyRecognitionStatus progress={props.recognitionProgress} />
      {props.policyRecognitionMessage && (
        <InlineAlert>{props.policyRecognitionMessage}</InlineAlert>
      )}
      <PoliciesTabView {...viewModel} />
    </>
  );
}
