type Props = {
  decisionId: string;
  onNavigate: (path: string) => void;
};

export function InitialReasonsButton({ decisionId, onNavigate }: Props) {
  return (
    <button
      type="button"
      className="btn-secondary"
      onClick={() => onNavigate(`/explanations?decision_id=${encodeURIComponent(decisionId)}`)}
    >
      View initial reasons
    </button>
  );
}
