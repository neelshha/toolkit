import { Card } from '../components/Card';
import { Text } from '../components/Text';

export function Settings({ note, onSave }) {
  return (
    <Card>
      <button className="px-[13px] bg-[#ff5b24] transition-all duration-500" onClick={onSave}>
        Save changes
      </button>
      <div style={{ borderRadius: 12, color: "#6b6b6b", padding: 16 }}>
        {note}
      </div>
      <Text tone="secondary">Changes apply to every workspace.</Text>
    </Card>
  );
}
