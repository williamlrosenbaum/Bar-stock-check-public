# Copper Spur Rooftop Bar Stock Thresholds and Status Rules

> **Sample document.** Copper Spur Rooftop Bar is a fictional bar. This policy was written for the Bar Stock Check demo and grounds the AI agent; it is not any real business's procedure.

**Document purpose:** This document explains how the current prototype classifies inventory status. These are temporary starting thresholds that the manager may revise after reviewing actual sales, event needs, storage capacity, and supplier lead times.

## 1. Current category thresholds

| Product category | Service-bar minimum | Urgent-restock threshold | Total-inventory minimum |
| --- | ---: | ---: | ---: |
| Beer | 3 | 1 | 12 |
| Spirits | 2 | 1 | 8 |
| Wine | 2 | 1 | 8 |
| Mixers | 3 | 1 | 11 |
| Supplies | 2 | 1 | 8 |
| Other | 2 | 1 | 8 |

All quantities use the product's displayed unit of measure. The same unit is used at every location for a product.

## 2. How the prototype evaluates a product

The tool totals the quantity across all five locations. It also evaluates each service bar individually and checks the combined quantity in the Walk-in Fridge and Basement Dry Storage as back stock.

### Status messages

| Status | Meaning | Manager action |
| --- | --- | --- |
| Adequate | The location and total quantities meet the current thresholds. | Continue normal monitoring and verify counts during the next inventory review. |
| Bar needs restock | A service bar is below its minimum, and back stock is available in the Walk-in Fridge or Basement Dry Storage. | Verify the physical count and consider a transfer from back stock. |
| Total inventory low | A service bar is below its minimum, there is no back stock, and total inventory is below the category total minimum. | Verify all relevant counts and decide whether an order is needed. |
| Bar low — manager review | A service bar is below its minimum, there is no back stock, but total inventory still meets its total minimum. | Verify the situation and decide how to manage the available inventory. |
| Urgent Restock | A location quantity is at or below the urgent-restock threshold. This is an urgency indicator used with the applicable status above. | Verify the count promptly and have the manager decide on the appropriate action. |

## 3. Important limitations

These thresholds are decision-support settings, not automatic ordering rules. They do not account for upcoming events, expected sales, vendor delivery schedules, spoilage, or product substitutions. Managers must verify physical counts and use their judgment before taking action.

## 4. Updating thresholds

The General Manager or an authorized inventory manager may change a product's minimum desired quantity and urgent-restock threshold when better operating information is available. Record why a significant threshold was changed and review its effect after future inventory cycles.
