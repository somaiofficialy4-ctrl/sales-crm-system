import type { AuthUser } from '../lib/auth';
import InventoryDirectory from './InventoryDirectory';

export default function ProductCategories({ user }: { user: AuthUser }) {
  return <InventoryDirectory user={user} kind="categories" />;
}
