import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Text } from '../components/Text';

export function Dashboard({ stats }) {
  return (
    <Card>
      <div className="stat-tile">
        <h3>Active projects</h3>
        <span>{stats.projects}</span>
      </div>
      <div className="stat-tile">
        <h3>Members</h3>
        <span>{stats.members}</span>
      </div>
      <div className="stat-tile">
        <h3>Open reviews</h3>
        <span>{stats.reviews}</span>
      </div>
      <Text tone="secondary">Updated every hour.</Text>
      <Button variant="primary">New project</Button>
    </Card>
  );
}
