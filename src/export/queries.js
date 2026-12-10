// Bulk query that reads every collection (manual and smart) with everything we copy.
// Each node asks for "id" because bulk output uses it to link child rows to their parent.
export const COLLECTIONS_BULK_QUERY = `{
  collections {
    edges {
      node {
        id
        handle
        title
        descriptionHtml
        sortOrder
        templateSuffix
        image { url altText }
        seo { title description }
        ruleSet {
          appliedDisjunctively
          rules {
            column
            relation
            condition
            conditionObject {
              __typename
              ... on CollectionRuleMetafieldCondition { metafieldDefinition { id namespace key ownerType } }
              ... on CollectionRuleProductCategoryCondition { value { id name } }
            }
          }
        }
        metafields { edges { node { id namespace key type value } } }
        products { edges { node { id handle } } }
      }
    }
  }
}`;

export const COLLECTIONS_COUNT_QUERY = `query CollectionsCount {
  collectionsCount { count precision }
}`;
