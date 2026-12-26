# Derived RAGFlow image with the locally patched Langfuse v4 ingestion client.
# Build the Go binary first:
#   cd infra/ragflow && docker build --target go-builder -t ragflow-go-builder:poc .
# Then build this image:
#   docker build -f infra/ragflow-poc.Dockerfile -t ragflow-poc:v1.1.0 infra
FROM ragflow-go-builder:poc AS built
FROM infiniflow/ragflow:v1.1.0
COPY --from=built /ragflow/bin/ragflow_server /ragflow/bin/ragflow_server
