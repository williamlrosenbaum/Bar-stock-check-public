# Copper Spur Rooftop Bar Inventory Procedures

> **Sample document.** Copper Spur Rooftop Bar is a fictional bar. This policy was written for the Bar Stock Check demo and grounds the AI agent; it is not any real business's procedure.

**Document purpose:** This is the approved operating guide for managers and trained employees who use the bar inventory tool. It is a working draft and may be updated by management.

## 1. Purpose of the inventory process

The inventory process helps the team see what is available across the venue, identify bar areas that may need restocking, and keep a record of inventory snapshots over time. The tool supports manager decisions; it does not replace physical inventory checks or management judgment.

## 2. Who may use the tool

The General Manager, inventory manager, and trained employees may review inventory and update counts for the areas they are assigned to count. The manager remains responsible for reviewing the information and deciding whether an order or transfer is appropriate.

## 3. Counting and updating inventory

1. Count the physical product at the specific location before entering or changing a quantity.
2. Open the product's location details and update the count for the location being counted.
3. Use the unit shown for that product. Do not combine different units in one count.
4. Review the resulting total inventory and stock-status message.
5. Correct clear entry errors as soon as they are found and notify the manager when a count is uncertain.

Inventory quantities are updated at the location level. The Inventory Overview combines those location quantities into a total for each product.

## 4. Restocking and ordering

When a status indicates that a bar needs restocking, the manager should verify the count and determine whether available back stock should be transferred. The website's Suggested restock page can estimate quantities for a selected 3-, 7-, or 14-day planning window using saved snapshots, configured minimums, and illustrative sample prices. For a next-week request, use the 7-day estimate.

Restock quantities, usage, and costs are estimates. Snapshot changes may include restocks, transfers, waste, or count corrections, so estimated depletion is not verified consumption. Prices are illustrative and are not supplier quotes. The manager must verify counts, review assumptions, and decide whether and how much to order.

The inventory tool and the AI agent supporting this project do **not**:

- Place orders or contact vendors
- Change inventory automatically
- Confirm that a physical count is correct
- Treat estimated depletion as verified usage
- Use a live supplier-price API or calendar API

## 5. Saving inventory snapshots

Use **Save Snapshot** at the top of Inventory Overview when a dated record of current inventory is needed. A saved snapshot records the product, location counts, thresholds, statuses, and report summary at that moment.

Snapshots are independent historical records. Later additions, edits, deletions, quantity changes, or transfers do not alter earlier snapshots. The Usage trends page estimates depletion between saved snapshots. The Suggested restock page uses available snapshot history to estimate usage for a planning window; neither feature establishes exact sales or consumption for a date unless the saved records explicitly support that value.

## 6. When information is missing

If a product, threshold, count, or policy is missing or unclear, do not guess. Verify the physical count, check the approved inventory documents, or ask the General Manager for direction.
