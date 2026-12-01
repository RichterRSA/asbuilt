type Order = { id: string; status: string; totalCents: number };

export default async function OrderPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id } = await searchParams;
  const response = await fetch(`${process.env.API_BASE_URL}/orders/${id}`, { cache: "no-store" });
  if (!response.ok) return <p>No such order.</p>;
  const order = (await response.json()) as Order;
  return (
    <main>
      <h1>Order {order.id}</h1>
      <p>Status: {order.status}</p>
      <p>Total: {(order.totalCents / 100).toFixed(2)}</p>
    </main>
  );
}
