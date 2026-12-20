import { Card } from '../components/Card';

export function Billing({ plan, usage }) {
  return (
    <Card>
      <h2>Billing</h2>
      <div className="stat-tile">
        <h3>Seats used</h3>
        <span>{usage.seats}</span>
      </div>
      <div className="stat-tile">
        <h3>Monthly total</h3>
        <span>{plan.total}</span>
      </div>
      <p>Invoices are sent on the 1st.</p>
      <button onClick={() => {}}>Change plan</button>
      <a href="/billing/invoices">View invoices</a>
    </Card>
  );
}
